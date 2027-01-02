import ipaddr from 'ipaddr.js'
import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { registry, history } from '../../src/lib/inventory/foundation/registry'
import { livePlan, historicalPlan, health } from '../../src/lib/inventory/reconciliation/query'
import { observeReplacement } from '../../src/lib/inventory/reconciliation/replacement'
import { managedTargets } from '../../src/lib/inventory/compliance/managed'

const url = process.env.INVENTORY_TEST_DATABASE_URL
const local =
  url &&
  new URL(url).pathname === '/inventory_test' &&
  ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
const suite = local ? test : test.skip

suite(
  'rehearses live and historical migration, reviewed changes and hardware continuity',
  async () => {
    process.env.DATABASE_URL = url!
    const { prisma: db } = await import('../../src/lib/prisma')
    const { reconcile, inspectMerge } =
      await import('../../src/lib/inventory/reconciliation/mutation')
    const { history: captures } = await import('../../src/lib/backups/read')
    const actor = { id: randomUUID(), userName: 'admin', role: 'admin' }
    const save = (change: unknown) =>
      reconcile(actor, { change, reason: 'Rehearsal', ticket: 'NET-12' })
    await expect(reconcile({ ...actor, role: 'member' }, {})).rejects.toThrow('Administrator')
    await expect(inspectMerge({ ...actor, role: 'member' }, {})).rejects.toThrow('Administrator')
    const id = actor.id
    const ip = '2001:db8:' + id.slice(0, 4) + ':' + id.slice(4, 8) + '::1'
    const name = 'switch-' + id
    const original = await db.device.create({
      data: { name, vendor: 'Cisco', model: 'test', serialNumber: id, heightU: 1 },
    })
    const spare = await db.device.create({
      data: {
        name: 'spare',
        serialNumber: id + '-new',
        vendor: 'Cisco',
        model: 'test',
        status: 'SPARE',
        heightU: 1,
      },
    })
    const primary = await db.legacyDevice.create({
      data: {
        site: id,
        siteKey: id,
        hostname: name,
        hostnameKey: name,
        managementIp: ip,
        deviceType: 'ios',
        serialNumber: id,
      },
    })
    await db.inventorySource.create({
      data: {
        kind: 'LEGACY',
        deviceId: original.id,
        legacyDeviceId: primary.id,
        serialAtLink: id,
        sourceKey: id,
        sourceLabel: name,
        matchedOn: 'SERIAL',
      },
    })
    await db.$executeRaw`INSERT INTO inventory.managed(id,name,kind,ip,status) VALUES(${id},${name},'Standalone',${ip}::inet,'ACTIVE')`
    await db.$executeRaw`INSERT INTO inventory.assignment(managed,asset,member) VALUES(${id},${original.id},1)`
    await db.$executeRaw`INSERT INTO backups.device(id,name,ip,site,platform,credentials) VALUES(${id},${name},${ip}::inet,'test','iosxe','x')`
    const plan = async () => livePlan(db, await registry(db))
    const first = await plan()
    const rows = first.rows.filter((r) => r.ref === primary.id || r.ref === id)
    expect(rows.map((r) => r.status)).toEqual(['Ready', 'Ready'])
    expect(rows.every((r) => r.owner === id)).toBe(true)
    const request = { action: 'live', token: first.token, ids: rows.map((r) => r.id) }
    expect(await save(request)).toBe(2)
    await expect(save(request)).rejects.toThrow('preview')
    const updated = await plan()
    expect(
      health(await registry(db), updated.rows).filter(
        (r) => r.name === name && r.category === 'Coverage',
      ),
    ).toHaveLength(0)
    const archive = id + '-archive'
    await db.$executeRaw`INSERT INTO backups.device(id,name,ip,site,platform,archive) VALUES(${archive},${name},${ip}::inet,'test','archive',true)`
    for (const mode of ['old', 'exact', 'day', 'live']) {
      const ref = id + mode
      await db.$executeRaw`INSERT INTO backups.run(id,profile,started,status,expected,fingerprint)
 VALUES(${ref},'archive-cli',now(),'success','[]',${ref})`
      await db.$executeRaw`INSERT INTO backups.capture(id,run,device,name,site,platform,collected,status,serial,archive_path,archive_date)
 VALUES(${ref},${ref},${mode === 'live' ? id : archive},${name},'test',${mode === 'live' ? 'iosxe' : 'archive'},CASE WHEN ${mode}='old' THEN now()-interval '1 year' ELSE now() END,'success',${mode === 'live' ? id : null},${mode === 'live' ? null : ref},CASE WHEN ${mode}='day' THEN (now() AT TIME ZONE 'Asia/Jakarta')::date END)`
    }
    const past = await historicalPlan(db)
    const groups = past.rows.filter((r) => r.ref === archive)
    expect(groups.find((g) => g.status === 'Ready')?.count).toBe(1)
    expect(groups.find((g) => g.status === 'Review')?.count).toBe(2)
    await save({ action: 'history', token: past.token, ids: [groups.find((g) => g.owner)!.id] })
    const linked = await captures(null, 0, id)
    expect(linked).toHaveLength(2)
    expect(linked.every((c) => c.hardware === id)).toBe(true)
    const oldDate = groups.find((g) => g.status === 'Review')!.first
    const range = { from: oldDate, through: oldDate }
    const older = await historicalPlan(db, range)
    const oldGroup = older.rows.find((r) => r.ref === archive)!
    expect(oldGroup.count).toBe(1)
    await save({ action: 'history', range, token: older.token, ids: [oldGroup.id], owner: id })
    const remaining = await historicalPlan(db)
    await save({
      action: 'history',
      token: remaining.token,
      ids: [remaining.rows.find((r) => r.ref === archive)!.id],
      owner: id,
    })
    expect((await captures(null, 0, id)).find((c) => c.id === id + 'old')?.hardware).toBeNull()
    const run = id + 'live'
    const { seal, fingerprint } = await import('../../src/lib/backups/storage')
    process.env.BACKUP_KEY_1 = '12'.repeat(32)
    process.env.BACKUP_KEY_VERSION = '1'
    const config = Buffer.from('hostname ' + name)
    const hash = fingerprint(config)
    await db.$executeRaw`INSERT INTO backups.content(hash,size,payload) VALUES(${hash},${config.length},${await seal(config, 'content:' + hash)})`
    await db.$queryRaw`SELECT 1 FROM backups.ensure_month(now())`
    await db.$executeRaw`INSERT INTO backups.result(capture,collected,device,ordinal,command,category,status,hash)
    SELECT id,collected,device,1,'show run','configuration','success',${hash} FROM backups.capture WHERE id=${run}`
    expect((await managedTargets(db, [])).find((m) => m.id === id)?.config).toMatchObject({
      backup: true,
      id: hash,
    })
    const { syncPending } = await import('../../src/lib/backups/lifecycle')
    await db.$executeRaw`UPDATE backups.device SET asset=${original.id},serial=${id} WHERE id=${id}`
    await db.$executeRaw`UPDATE backups.capture SET owner=${original.id},serial=NULL,sync='pending' WHERE id=${run}`
    await syncPending()
    expect(await db.inventoryConfig.findUnique({ where: { deviceId: original.id } })).toBeNull()
    expect(
      await db.$queryRaw<{ sync: string }[]>`SELECT sync FROM backups.capture WHERE id=${run}`,
    ).toEqual([{ sync: 'unverified' }])
    await db.legacyIngestReceipt.create({
      data: {
        runId: id,
        deviceId: primary.id,
        feature: 'health',
        payloadHash: id,
        collectedAt: new Date(),
      },
    })
    expect((await history(db, 'managed', id)).observations[0].hardware).toBe(id)
    const targets = async () =>
      managedTargets(db, [
        {
          id: original.id,
          name,
          kind: 'device',
          members: [],
          aciLinked: false,
          config: { id, platform: 'iosxe', collectedAt: new Date() },
        },
      ])
    expect((await targets()).find((m) => m.id === id)?.config?.id).toBe(id)
    await db.legacyDevice.update({
      where: { id: primary.id },
      data: { serialNumber: 'unexpected' },
    })
    expect((await targets()).find((m) => m.id === id)?.config).toBeNull()
    const different = { entity: 'device', old: original.id, keep: spare.id }
    const blocked = await inspectMerge(actor, different)
    await expect(save({ action: 'merge', pair: different, token: blocked.token })).rejects.toThrow(
      'serial',
    )
    const approval = {
      action: 'approve',
      managed: id,
      incoming: spare.id,
      outgoing: original.id,
      starts: new Date(Date.now() - 60000).toISOString(),
      expires: new Date(Date.now() + 600000).toISOString(),
      disposition: 'RMA',
    }
    await save(approval)
    await expect(
      Promise.resolve(
        db.$executeRaw`INSERT INTO inventory.assignment(managed,asset,member) VALUES(${id},${spare.id},2)`,
      ),
    ).rejects.toThrow('reserved')
    const [swap] = await db.$queryRaw<
      { id: string }[]
    >`SELECT id FROM inventory.replacement WHERE managed=${id}`
    await expect(
      save({ action: 'complete', id: swap.id, member: 2, serial: spare.serialNumber }),
    ).rejects.toThrow('window')
    await db.$transaction((tx) => observeReplacement(tx, primary.id, 'unexpected', new Date()))
    expect((await registry(db)).assets.find((a) => a.id === original.id)?.managed).toBe(id)
    await db.legacyDevice.update({
      where: { id: primary.id },
      data: { serialNumber: spare.serialNumber },
    })
    // The collector timestamps the observation before ingestion starts its transaction.
    const collectedAt = new Date(Date.now() - 1000)
    await db.$transaction((tx) =>
      observeReplacement(tx, primary.id, spare.serialNumber!, collectedAt),
    )
    const after = await registry(db)
    expect(after.assets.find((a) => a.id === original.id)?.status).toBe('RMA')
    expect(after.assets.find((a) => a.id === spare.id)?.managed).toBe(id)
    expect((await captures(null, 0, id)).find((c) => c.id === id + 'live')?.hardware).toBe(id)
    expect((await history(db, 'managed', id)).assignments).toHaveLength(2)
    expect((await managedTargets(db, [])).find((m) => m.id === id)?.config).toBeNull()
    const duplicate = await db.device.create({
      data: { name: 'duplicate', vendor: 'Cisco', model: 'test', heightU: 1 },
    })
    const pair = { entity: 'device', old: duplicate.id, keep: spare.id }
    await save({ action: 'merge', pair, token: (await inspectMerge(actor, pair)).token })
    expect((await registry(db)).assets.some((a) => a.id === duplicate.id)).toBe(false)
    await expect(
      Promise.resolve(db.device.update({ where: { id: duplicate.id }, data: { name: 'revived' } })),
    ).rejects.toThrow('surviving')
    const keep = id + '-keep'
    await db.$executeRaw`INSERT INTO inventory.managed(id,name,kind,status) VALUES(${keep},${name},'Standalone','ACTIVE')`
    const logical = { entity: 'managed', old: id, keep }
    await save({
      action: 'merge',
      pair: logical,
      token: (await inspectMerge(actor, logical)).token,
    })
    expect((await history(db, 'managed', keep)).links).toHaveLength(2)
    expect(await captures(null, 0, keep)).toHaveLength(4)
    expect((await registry(db)).assets.find((a) => a.id === spare.id)?.managed).toBe(keep)
  },
  30000,
)

suite('groups new collection targets once and leaves competing identities for review', async () => {
  process.env.DATABASE_URL = url!
  const { prisma: db } = await import('../../src/lib/prisma')
  const { reconcile } = await import('../../src/lib/inventory/reconciliation/mutation')
  const id = randomUUID()
  const ip = '2001:db8:' + id.slice(0, 4) + ':' + id.slice(4, 8) + '::9'
  const actor = { id, userName: id, role: 'admin' }
  const source = await db.legacyDevice.create({
    data: {
      site: id,
      siteKey: id,
      hostname: id,
      hostnameKey: id,
      managementIp: ip,
      deviceType: 'ios',
    },
  })
  await db.$executeRaw`INSERT INTO backups.device(id,name,ip,site,platform,credentials) VALUES(${id},${id.toUpperCase()},${ip}::inet,'test','iosxe','x')`
  const plan = await livePlan(db, await registry(db))
  const rows = plan.rows.filter((r) => r.ref === id || r.ref === source.id)
  expect(rows.map((r) => r.status)).toEqual(['Create', 'Create'])
  await reconcile(actor, {
    reason: 'Consolidate',
    change: { action: 'live', ids: rows.map((r) => r.id), token: plan.token },
  })
  const managed = (await registry(db)).managed.filter((m) => m.ip === ipaddr.parse(ip).toString())
  expect(managed).toHaveLength(1)
  expect((await history(db, 'managed', managed[0].id)).links).toHaveLength(2)
  const mismatch = await db.legacyDevice.create({
    data: {
      site: id,
      siteKey: id,
      hostname: 'other',
      hostnameKey: 'other',
      managementIp: ip,
      deviceType: 'ios',
    },
  })
  expect(
    (await livePlan(db, await registry(db))).rows.find((r) => r.ref === mismatch.id)?.status,
  ).toBe('Review')
})

suite('stack replacement requires the approved member, serial and time window', async () => {
  process.env.DATABASE_URL = url!
  const { prisma: db } = await import('../../src/lib/prisma')
  const { reconcile } = await import('../../src/lib/inventory/reconciliation/mutation')
  const id = randomUUID()
  const actor = { id, userName: id, role: 'admin' }
  const save = (change: unknown) => reconcile(actor, { reason: 'Member swap', change })
  const stack = await db.deviceStack.create({ data: { name: id } })
  const common = { vendor: 'Cisco', model: 'test', heightU: 1 }
  const active = await db.device.create({
    data: { ...common, name: id, serialNumber: id, deviceStackId: stack.id, stackMember: 2 },
  })
  const spare = await db.device.create({
    data: { ...common, name: id + 'spare', serialNumber: id + 'new', status: 'SPARE' },
  })
  await db.$executeRaw`INSERT INTO inventory.managed(id,name,kind,status) VALUES(${id},${id},'Stack','ACTIVE')`
  await db.$executeRaw`INSERT INTO inventory.assignment(managed,asset,member) VALUES(${id},${active.id},2)`
  const request = {
    action: 'approve',
    managed: id,
    incoming: spare.id,
    outgoing: active.id,
    disposition: 'FAULTY',
    expires: new Date(Date.now() + 600000).toISOString(),
  }
  await expect(
    save({
      ...request,
      starts: new Date(Date.now() - 120000).toISOString(),
      expires: new Date(Date.now() - 60000).toISOString(),
    }),
  ).rejects.toThrow('window')
  const current = async () =>
    (
      await db.$queryRaw<
        { id: string }[]
      >`SELECT id FROM inventory.replacement WHERE managed=${id} AND state='Approved'`
    )[0].id
  await save({ ...request, starts: new Date(Date.now() + 60000).toISOString() })
  const early = await current()
  const install = { action: 'complete', member: 2, serial: spare.serialNumber }
  await expect(save({ ...install, id: early })).rejects.toThrow('window')
  await save({ action: 'cancel', id: early })
  await save({ ...request, starts: new Date(Date.now() - 60000).toISOString() })
  const approved = await current()
  await expect(save({ ...install, id: approved, serial: 'unknown' })).rejects.toThrow('serial')
  await expect(save({ ...install, id: approved, member: 1 })).rejects.toThrow('member')
  await save({ ...install, id: approved })
  expect(await db.device.findUnique({ where: { id: spare.id } })).toMatchObject({
    deviceStackId: stack.id,
    stackMember: 2,
    status: 'ACTIVE',
  })
  expect(await db.device.findUnique({ where: { id: active.id } })).toMatchObject({
    deviceStackId: null,
    stackMember: null,
    status: 'FAULTY',
  })
})
