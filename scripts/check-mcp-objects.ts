import assert from 'node:assert/strict'
import { prisma as db } from '../src/lib/prisma'

type FixtureResult = {
  rows: Record<string, unknown>[]
  total: number
  nextOffset: number | null
  sync: unknown[]
  warning: string
  fallback: boolean
  leafResolution?: string
  peerGroups?: unknown[]
}

export async function checkObjects(call: (name: string, args?: object) => Promise<FixtureResult>) {
  const now = new Date()
  await db.apicHost.update({
    where: { id: 'a' },
    data: { lastNodeSyncAt: now, lastBdSyncAt: now, lastEpgSyncAt: now },
  })
  await db.apicHost.create({ data: { id: 'other', name: 'Other', host: 'private2' } })
  const bd = {
    name: 'Shared',
    dn: 'uni/tn-common/BD-Shared',
    tenant: 'common',
    vrf: 'Blue',
    unicastRoute: true,
    l3Outs: ['WAN'],
    searchText: '',
    subnets: [{ ip: '10.1.2.1/24' }, { ip: '2001:db8::1/64' }, { ip: 'broken' }],
  }
  await db.bdSnapshot.createMany({
    data: [
      { ...bd, apicHostId: 'a', id: 'bd' },
      { ...bd, apicHostId: 'other', id: 'bd2', subnets: [{ ip: '10.1.0.1/16' }] },
    ],
  })
  const epg = {
    apicHostId: 'a',
    tenant: 'Prod',
    appProfile: 'App',
    name: 'Web',
    dn: 'uni/tn-Prod/ap-App/epg-Web',
    bridgeDomain: 'Shared',
    providedContracts: ['HTTPS'],
    consumedContracts: ['DNS'],
    domains: ['DC (physical)', 'uni/secret'],
  }
  const peer = {
    ...epg,
    tenant: 'Dev',
    dn: 'uni/tn-Dev/ap-App/epg-Web',
    providedContracts: [],
    consumedContracts: ['HTTPS'],
  }
  await db.epgSnapshot.createMany({
    data: [
      { ...epg, id: 'web' },
      { ...peer, id: 'peer' },
      { ...peer, id: 'otherWeb', apicHostId: 'other' },
      { ...epg, id: 'sameRole', name: 'API', dn: 'uni/tn-Prod/ap-App/epg-API' },
    ],
  })
  const member = { apicHostId: 'a', bdId: 'bd', tenant: epg.tenant, appProfile: epg.appProfile }
  await db.bdEpgRelation.createMany({
    data: [
      { ...member, name: 'Web', dn: epg.dn, epgId: 'web' },
      { ...member, name: 'Missing', dn: 'uni/hidden' },
    ],
  })
  const path = {
    apicHostId: 'a',
    epgId: 'web',
    pathTDn: 'topology/hidden',
    pod: '1',
    encap: 'vlan-10',
  }
  await db.epgPathBinding.createMany({
    data: [
      { ...path, dn: 'one', node: '101-102', port: 'Servers', pathType: 'vpc' },
      { ...path, dn: 'two', node: '103', port: 'eth1/1', encap: 'vlan-20' },
      {
        ...path,
        dn: 'three',
        node: '',
        port: 'topology/hidden',
        pathType: 'unknown',
        encap: 'vlan-30',
      },
    ],
  })
  await db.endpoint.update({ where: { id: 'one' }, data: { epgId: 'web', epgDn: epg.dn } })
  await db.endpoint.update({ where: { id: 'old' }, data: { epgId: 'peer', epgDn: peer.dn } })
  const { id, ...copy } = await db.endpoint.findUniqueOrThrow({ where: { id: 'one' } })
  assert.equal(id, 'one')
  await db.endpoint.create({ data: { ...copy, ip: '192.0.2.3' } })
  const lookup = await call('search_bds', {
    containsIp: '10.1.2.3',
    routing: 'yes',
    l3Out: 'WAN',
    limit: 1,
  })
  assert.equal(lookup.total, 2)
  assert.equal(lookup.nextOffset, 1)
  assert.deepEqual(lookup.rows[0].matchedSubnets, ['10.1.2.1/24'])
  assert.deepEqual(
    (await call('search_bds', { containsIp: '10.1.2.3', offset: 1 })).rows[0].matchedSubnets,
    ['10.1.0.1/16'],
  )
  assert.equal((await call('search_bds', { containsIp: '2001:db8::f' })).total, 1)
  const details = await call('get_bd_details', { id: 'bd' })
  assert.equal(details.rows[0].knownEpgs, 2)
  assert.equal(details.rows[0].resolvedEpgs, 1)
  assert.match(details.warning, /unresolved/)
  assert.match(String(details.rows[0].link), /recordId=bd/)
  const members = await call('search_epgs', { bdId: 'bd' })
  assert.equal(members.total, 2)
  assert.equal(members.rows[0].resolved, false)
  assert.equal(members.rows[0].id, null)
  assert.ok(!members.rows[0].link)
  const web = await call('get_epg_details', { id: 'web' })
  assert.equal(web.rows[0].bdTenant, 'common')
  assert.equal(web.rows[0].staticBindings, 3)
  assert.equal(web.rows[0].activeMacs, 1)
  assert.equal(web.rows[0].activePlacements, 2)
  assert.equal(web.sync.length, 3)
  assert.match(String(web.rows[0].link), /recordId=web/)
  const peers = await call('search_epgs', { peerOf: 'web', contract: 'HTTPS' })
  assert.equal(peers.total, 1)
  assert.deepEqual(peers.peerGroups, [{ tenant: 'Dev', epgIds: ['peer'] }])
  assert.equal(
    (
      await call('search_epgs', {
        leaf: 101,
        filters: { or: [{ field: 'vlan', operator: 'eq', value: 20 }] },
      })
    ).total,
    0,
  )
  assert.equal(
    (
      await call('search_epgs', {
        role: 'provider',
        filters: { and: [{ field: 'contract', operator: 'eq', value: 'DNS' }] },
      })
    ).total,
    0,
  )
  assert.equal(peers.rows[0].id, 'peer')
  assert.equal(peers.rows[0].contractIdentityVerified, false)
  assert.match(peers.warning, /Unverified/)
  assert.equal((await call('search_epgs', { contract: 'DNS', role: 'provider' })).total, 0)
  assert.equal((await call('search_epgs', { leaf: 101, vlan: 20 })).total, 0)
  assert.equal((await call('search_epgs', { leaf: 102, vlan: 10 })).total, 1)
  const filters = {
    and: [{ field: 'leaf', operator: 'neq', value: 101 }],
    or: [{ field: 'name', operator: 'contains', value: 'web' }],
  }
  assert.equal((await call('search_epgs', { filters })).total, 2)
  const paths = await call('list_epg_bindings', { epgId: 'web', filters })
  assert.equal(paths.total, 2)
  assert.equal(paths.rows.find((r) => r.pathType === 'unknown')?.port, null)
  const vpc = await call('list_epg_bindings', { leaf: '102', vlan: 10 })
  assert.deepEqual(vpc.rows[0].leaves, ['101', '102'])
  assert.doesNotMatch(
    JSON.stringify({ lookup, details, members, web, peers, paths, vpc }),
    /uni\/|topology\/|private|selected=/,
  )
  const noActive = await call('search_endpoints', { epgId: 'peer' })
  assert.equal(noActive.total, 0)
  assert.equal(noActive.fallback, false)
  assert.ok(noActive.warning)
  assert.equal((await call('search_endpoints', { epgId: 'peer', status: 'historical' })).total, 1)
  const stats = (await call('get_endpoint_stats', { epgId: 'web' })).rows[0]
  assert.equal(stats.placements, 2)
  assert.equal(stats.uniqueMacs, 1)

  const device = {
    name: 'Leaf1',
    vendor: 'Cisco',
    model: 'N9K',
    serialNumber: 'SER-99',
    managementIp: '192.0.2.199',
    assetTag: 'TAG99',
    heightU: 1,
  }
  await db.device.create({
    data: {
      ...device,
      id: 'asset',
      rackPosition: 8,
      rack: { create: { name: 'R5', heightU: 42, site: { create: { name: 'DC' } } } },
    },
  })
  await db.device.create({
    data: { ...device, id: 'spare', serialNumber: 'spare', managementIp: null, assetTag: null },
  })
  await db.nodeSnapshot.createMany({
    data: ['101', '102'].map((nodeId) => ({
      id: nodeId,
      apicHostId: 'a',
      nodeId,
      podId: '1',
      dn: 'topology/pod-1/node-' + nodeId,
    })),
  })
  await db.inventorySource.create({
    data: {
      nodeSnapshotId: '101',
      kind: 'ACI',
      deviceId: 'asset',
      matchedOn: 'SERIAL',
      serialAtLink: 'SER-99',
      sourceLabel: 'Leaf1',
      sourceKey: 'source1',
    },
  })
  const leaf = { apicId: 'a', pod: 1, leaf: 101 }
  const found = await call('search_inventory_devices', leaf)
  assert.equal(found.leafResolution, 'linked')
  assert.equal(found.rows[0].rackPosition, 8)
  assert.equal(found.rows[0].site, 'DC')
  assert.equal(found.rows[0].managementIp, device.managementIp)
  assert.equal(
    (await call('search_inventory_devices', { ...leaf, leaf: 102 })).leafResolution,
    'unlinked',
  )
  assert.equal(
    (await call('search_inventory_devices', { ...leaf, apicId: 'other' })).leafResolution,
    'missing',
  )
  assert.equal((await call('search_inventory_devices', { source: 'unlinked' })).total, 1)
  await db.deviceStack.create({
    data: {
      id: 'stack',
      name: 'Access',
      observedManagementIp: '192.0.2.200',
      source: {
        create: {
          kind: 'LEGACY',
          sourceLabel: 'stack-legacy',
          sourceKey: 'legacy',
          matchedOn: 'MANUAL_SELECTION',
          legacyDeviceId: 'b',
        },
      },
    },
  })
  await db.device.update({
    where: { id: 'spare' },
    data: { deviceStackId: 'stack', stackRole: 'MEMBER', stackMember: 2 },
  })
  const legacy = await call('search_inventory_devices', {
    stack: 'Access',
    source: 'legacy',
    stackMember: 2,
  })
  assert.equal(legacy.rows[0].stackRole, 'MEMBER')
  assert.equal(legacy.rows[0].managementIp, '192.0.2.200')
  const asset = await call('get_inventory_device_details', { id: 'asset' })
  assert.match(String(asset.rows[0].link), /inventory\/devices\/asset/)
  assert.equal(asset.rows[0].rackHeightU, 42)
  const result = await call('search_inventory_devices', {
    query: device.serialNumber,
    managementIp: device.managementIp,
    filters: { or: [{ field: 'assetTag', operator: 'eq', value: 'TAG99' }] },
  })
  assert.equal(result.total, 1)
  await db.nodeSnapshot.update({ where: { id: '101' }, data: { inventoryRevision: 1 } })
  assert.equal((await call('search_inventory_devices', leaf)).leafResolution, 'pending')
  await db.inventorySource.update({
    where: { deviceId: 'asset' },
    data: { conflictReason: 'changed serial' },
  })
  const conflict = await call('search_inventory_devices', leaf)
  assert.equal(conflict.total, 0)
  assert.equal(conflict.leafResolution, 'conflict')
  assert.ok(conflict.warning)
  const logs = JSON.stringify(
    await db.mcpEvent.findMany({
      where: { tool: { contains: 'inventory' } },
      select: { params: true },
    }),
  )
  assert.match(logs, /assetTag/)
  assert.doesNotMatch(logs, /TAG99|SER-99|192\.0\.2\.199|"asset"/)
  console.log('MCP object relationships passed')
}
