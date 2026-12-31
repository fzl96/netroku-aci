import { checkObjects } from './check-mcp-objects'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { POST } from '../src/app/api/mcp/route'
import { prisma as db } from '../src/lib/prisma'
import { settings, cleanup } from '../src/lib/mcp/service'
import { issue, digest } from '../src/lib/mcp/security'
import { tools } from '../src/lib/mcp/catalog'

assert.match(
  process.env.DATABASE_URL ?? '',
  /^postgresql:\/\/postgres:fixture@127\.0\.0\.1:\d+\/postgres$/,
)
const secret = issue()
const url = new URL('http://localhost/api/mcp')
const request = () =>
  new Request(url, { method: 'POST', headers: { authorization: 'Bearer ' + secret } })
assert.equal((await POST(request())).status, 404)
await settings()
await db.mcpSettings.update({ where: { id: 1 }, data: { enabled: true } })
assert.equal((await POST(request())).status, 401)
const token = await db.mcpToken.create({
  data: { name: 'test', digest: digest(secret), tools, networks: [], rpm: 150, concurrency: 5 },
})
await db.apicHost.create({
  data: {
    id: 'a',
    name: 'Fabric',
    host: 'private',
    lastEndpointSyncAt: new Date(0),
    schedule: { create: { enabled: true, encUsername: 'x', encPassword: 'x' } },
  },
})
const mac = 'AA:BB:CC:DD:EE:FF'
const placement = {
  mac,
  ip: '192.0.2.1',
  apicHostId: 'a',
  node: '101',
  interface: 'eth1/1',
  vlan: 'vlan-10',
  dn: 'hidden',
}
await db.endpoint.createMany({
  data: [
    { ...placement, id: 'one' },
    {
      ...placement,
      id: 'old',
      interface: 'eth1/2',
      ip: '192.0.2.2',
      isActive: false,
      firstSeenAt: new Date(0),
    },
  ],
})
await db.legacyDevice.create({
  data: {
    id: 'b',
    site: 'test',
    siteKey: 'test',
    hostname: 'switch',
    hostnameKey: 'switch',
    managementIp: 'private',
    deviceType: 'switch',
  },
})
await db.legacyEndpoint.create({
  data: {
    deviceId: 'b',
    mac: mac.toLowerCase(),
    ipKey: '',
    interface: 'Gi1',
    interfaceKey: 'gi1',
    vlan: '10',
  },
})
const client = new Client({ name: 'test', version: '1' })
await client.connect(
  new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: 'Bearer ' + secret } },
    fetch: async (input, init) => POST(new Request(input, init)),
  }),
)
assert.equal((await client.listTools()).tools.length, 13)
async function call(name: string, args = {}) {
  const r = await client.callTool({ name, arguments: args })
  assert.ok(!r.isError, name + ' ' + JSON.stringify(r))
  return JSON.parse(JSON.stringify(r.structuredContent))
}
const result = await call('search_endpoints', { query: 'aabb.ccdd.eeff', limit: 1 })
assert.equal(result.total, 2)
assert.equal(result.nextOffset, 1)
assert.ok(result.warning)
assert.ok(!JSON.stringify(result).includes('private'))
assert.equal((await call('search_endpoints', { query: '192.0.2.2' })).fallback, true)
assert.equal((await call('get_endpoint_history', { mac })).rows[0].id, 'old')
assert.equal((await call('get_endpoint_details', { source: 'aci', id: 'one' })).rows[0].node, '101')
assert.equal((await call('list_interface_endpoints', { interface: 'eth1/1' })).total, 1)
assert.equal((await call('list_vlan_endpoints', { vlan: 10 })).total, 2)
assert.deepEqual((await call('get_endpoint_stats')).rows[0], {
  count: 1,
  uniqueMacs: 1,
  placements: 2,
  label: 'all',
})
assert.equal((await call('get_endpoint_stats', { groupBy: 'source' })).total, 2)
assert.equal((await call('get_endpoint_stats', { groupBy: 'vlan' })).total, 1)
assert.equal((await call('search_endpoints', { query: 'no-match' })).sync, null)
assert.equal(
  (
    await call('search_endpoints', {
      filters: { and: [{ field: 'firstSeenAt', operator: 'lte', value: '2001-01-01T00:00:00Z' }] },
    })
  ).total,
  1,
)
assert.equal(
  (
    await call('search_endpoints', {
      filters: {
        and: [{ field: 'interface', operator: 'neq', value: 'Gi1' }],
        or: [{ field: 'node', operator: 'eq', value: '101' }],
      },
    })
  ).total,
  1,
)
assert.ok(
  (await client.callTool({ name: 'search_endpoints', arguments: { sql: 'anything' } })).isError,
)
await checkObjects(call)
await db.mcpToken.update({
  where: { id: token.id },
  data: { tools: ['search_epgs'], links: false },
})
assert.deepEqual(
  (await client.listTools()).tools.map((t) => t.name),
  ['search_epgs'],
)
assert.ok((await client.callTool({ name: 'search_inventory_devices', arguments: {} })).isError)
assert.doesNotMatch(
  JSON.stringify(await call('search_epgs', { leaf: 101 })),
  /managementIp|serialNumber|"link"/,
)
await db.mcpToken.update({ where: { id: token.id }, data: { tools: ['get_endpoint_stats'] } })
assert.equal((await client.listTools()).tools.length, 1)
assert.ok((await client.callTool({ name: 'search_endpoints', arguments: {} })).isError)
await client.close()
await db.mcpToken.update({ where: { id: token.id }, data: { revokedAt: new Date() } })
assert.equal((await POST(request())).status, 401)
await db.mcpEvent.updateMany({ where: { kind: 'auth' }, data: { at: new Date(0) } })
await cleanup()
assert.equal(await db.mcpEvent.count({ where: { kind: 'auth' } }), 0)
assert.ok((await db.mcpEvent.count({ where: { kind: 'tool' } })) > 0)
console.log('MCP integration passed')

// Exercise admin actions against the same isolated database, substituting only the session boundary.
const { mock } = await import('bun:test')
let admin = false
mock.module('server-only', () => ({}))
mock.module('@/lib/auth', () => ({
  requireSession: async () => {
    if (!admin) throw new Error('Forbidden')
    return { id: 'fixture-user' }
  },
  requireAdmin: async () => {
    if (!admin) throw new Error('Forbidden')
    return { id: 'fixture-admin' }
  },
}))
const { manage, readPanel, simulate } = await import('../src/lib/mcp/actions')
const { recordSelection } = await import('../src/lib/apic/record-selection')
await assert.rejects(recordSelection('bd', { apic: 'a', recordId: 'bd' }), /Forbidden/)
const options = { filter: '', days: 1, page: 0 }
await assert.rejects(readPanel(options), /Forbidden/)
await assert.rejects(manage({}), /Forbidden/)
admin = true
assert.equal(
  (await recordSelection('bd', { apic: 'a', recordId: 'bd' })).selected,
  'uni/tn-common/BD-Shared',
)
assert.equal(
  (await recordSelection('epg', { apic: 'a', recordId: 'web' })).selected,
  'uni/tn-Prod/ap-App/epg-Web',
)
assert.equal(
  (await recordSelection('epg', { apic: 'other', recordId: 'web' })).selected,
  'missing-record',
)
const created = await manage({
  action: 'create',
  data: {
    name: 'Play',
    tools: ['search_endpoints'],
    rpm: 5,
    concurrency: 1,
    networks: [],
    links: false,
    expiresAt: null,
  },
})
assert.ok(created.secret)
const panel = await readPanel(options)
assert.ok(panel.timeline.length)
const play = panel.tokens.find((t) => t.name === 'Play')!
assert.ok(!('digest' in play))
assert.ok(!JSON.stringify(panel).includes(created.secret))
const sim = await simulate(play.id, 'search_endpoints', {})
assert.ok('rows' in sim && !JSON.stringify(sim).includes('"link"'))
assert.ok('error' in (await simulate(play.id, 'get_endpoint_stats', {})))
const rotated = await manage({ action: 'rotate', id: play.id })
assert.ok(rotated.secret && rotated.secret !== created.secret)
await manage({ action: 'revoke', id: play.id })
assert.ok('error' in (await simulate(play.id, 'search_endpoints', {})))
console.log('Admin controls passed')
