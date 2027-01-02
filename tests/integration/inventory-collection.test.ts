import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { preview } from '../../src/lib/inventory/collection/resolve'
import { state } from '../../src/lib/inventory/collection/query'
import { decrypt } from '../../src/lib/crypto'

const url = process.env.INVENTORY_TEST_DATABASE_URL
const local =
  url &&
  new URL(url).pathname === '/inventory_test' &&
  ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
const suite = local ? test : test.skip

suite(
  'approval, independent workers, device credentials, windows and zone moves',
  async () => {
    process.env.DATABASE_URL = url!
    process.env.ENCRYPTION_KEY = '12'.repeat(32)
    const { prisma: db } = await import('../../src/lib/prisma')
    const { manageCollection, autoEnroll } =
      await import('../../src/lib/inventory/collection/mutation')
    const { plan } = await import('../../src/lib/backups/admin')
    const {
      readCollectionStatus,
      requestCollection,
      claimCollection,
      finishCollection,
      setDeviceCollection,
    } = await import('../../src/lib/legacy/collection/store')
    const id = randomUUID()
    const actor = { id, userName: 'test admin', role: 'admin' }
    const site = await db.site.create({ data: { name: 'dc-' + id } })
    const ip = '2001:db8:' + id.slice(0, 4) + ':' + id.slice(4, 8) + '::1'
    const name = 'router-' + id
    await db.$executeRaw`INSERT INTO inventory.managed(id,name,kind,ip,site_id,status,platform) VALUES(${id},${name},'Standalone',${ip}::inet,${site.id},'ACTIVE','iosxe')`
    const read = async () => {
      const s = await state(db)
      return { s, ...preview(s) }
    }
    const row = async (service = 'legacy') =>
      (await read()).rows.find((r) => r.managed === id && r.service === service)!
    const save = async (change: unknown, token?: string) =>
      manageCollection(actor, {
        change,
        token: token ?? (await read()).token,
        reason: 'Test review',
      })
    const before = (await readCollectionStatus()).managedDevices
    await expect(manageCollection({ ...actor, role: 'member' }, {})).rejects.toThrow(
      'Administrator',
    )
    const token = (await read()).token
    const username = 'test-user-' + id,
      secret = 'test-password-' + id
    await save({ action: 'credential', id: null, name: id, kind: 'password', username, secret })
    await expect(save({ action: 'zone', name: id }, token)).rejects.toThrow('preview')
    const credential = (await read()).s.credentials.find((c) => c.name === id)!.id
    await save({
      action: 'fleet',
      id: null,
      name: id,
      members: [],
      criteria: { site: site.id, status: 'ACTIVE', platform: 'IOSXE' },
    })
    const fleet = (await read()).s.fleets.find((g) => g.name === id)!.id
    const policy = {
      action: 'policy',
      id: null,
      managed: null,
      fleet,
      priority: 50,
      service: 'legacy',
      name: id,
      driver: 'cisco_xe',
      mode: 'all',
      profile: null,
      hours: 24,
      minute: 90,
      timezone: 'Asia/Jakarta',
      enabled: true,
      credential,
    }
    await save(policy)
    expect((await row()).state).toBe('Review')
    expect(await autoEnroll()).toBe(0)
    expect((await readCollectionStatus()).managedDevices).toBe(before)
    await save({ action: 'enroll', service: 'legacy', ids: [id] })
    expect((await row()).state).toBe('Enrolled')
    expect((await readCollectionStatus()).managedDevices).toBe(before + 1)
    await requestCollection()
    const claim = await claimCollection()
    const claimed = claim!.devices.find((d) => d.managementIp === ip)!
    expect(decrypt(claimed.encPassword)).toBe(secret)
    await finishCollection(claim!.runId, {
      devices: claim!.devices.length,
      published: 0,
      failureCount: 0,
      failures: [],
    })
    await expect(setDeviceCollection((await row()).source!, false)).rejects.toThrow('Inventory')
    const pause = { action: 'pause', managed: id, service: 'legacy' }
    await save({ ...pause, paused: true })
    expect((await readCollectionStatus()).managedDevices).toBe(before)
    await save({ ...pause, paused: false })
    await save({
      ...policy,
      name: 'backup-' + id,
      service: 'backup',
      profile: 'iosxe-configuration',
      driver: null,
      mode: null,
    })
    const backup = (await row('backup')).policy!
    await save({ action: 'auto', id: backup, enabled: true })
    expect(await autoEnroll()).toBe(1)
    expect(await autoEnroll()).toBe(0)
    const targets = async () => (await plan()).find((p) => p.id === 'inventory-' + backup)!.devices
    expect((await targets())[0].credentials).toEqual({ username, password: secret })
    await save({
      ...policy,
      service: 'diagnostics',
      name: 'diag-' + id,
      profile: 'iosxe-diagnostics',
      driver: null,
      mode: null,
    })
    await save({ action: 'enroll', service: 'diagnostics', ids: [id] })
    const diag = (await row('diagnostics')).policy!
    expect((await row('diagnostics')).source).toBe((await row('backup')).source)
    const window = {
      action: 'maintenance',
      managed: id,
      fleet: null,
      services: ['backup'],
      starts: new Date(Date.now() - 60000).toISOString(),
      ends: new Date(Date.now() + 3600000).toISOString(),
    }
    await save(window)
    expect((await row('backup')).state).toBe('Maintenance')
    expect((await plan()).find((s) => s.id === 'inventory-' + diag)!.devices).toHaveLength(1)
    expect((await row()).state).toBe('Enrolled')
    expect(await targets()).toHaveLength(0)
    await save({
      action: 'remove',
      entity: 'maintenance',
      id: (await read()).s.windows.find((w) => w.managed === id)!.id,
    })
    expect(await targets()).toHaveLength(1)
    await save({ action: 'fleet', id: null, name: 'also-' + id, members: [id], criteria: null })
    const second = (await read()).s.fleets.find((g) => g.name === 'also-' + id)!.id
    await save({ ...policy, fleet: second, name: 'tie-' + id })
    expect((await row()).state).toBe('Conflict')
    expect((await readCollectionStatus()).managedDevices).toBe(before)
    await save({ ...policy, fleet: null, managed: id, name: 'override-' + id })
    expect((await row()).state).toBe('Review')
    await save({ action: 'enroll', service: 'legacy', ids: [id] })
    await save({ action: 'zone', name: id })
    const zone = (await read()).s.zones.find((z) => z.name === id)!.id
    await save({ action: 'worker', id: null, zones: [zone], enabled: true, name: id })
    await save({ action: 'move', managed: id, zone, ip })
    expect((await row()).state).toBe('Blocked')
    expect(await targets()).toHaveLength(0)
    expect((await readCollectionStatus()).managedDevices).toBe(before)
    await save({ action: 'move', managed: id, zone: 'default', ip: ip.slice(0, -1) + '2' })
    expect(await autoEnroll()).toBe(0)
    expect((await row()).state).toBe('Review')
    await save({ action: 'enroll', service: 'legacy', ids: [id] })
    await save({ ...pause, paused: true })
    await save({ action: 'release', managed: id, service: 'legacy' })
    await save({ action: 'importMany', ids: [id], service: 'legacy' })
    await expect(save({ action: 'import', managed: id, service: 'legacy' })).rejects.toThrow(
      'override',
    )
    const result = await read()
    expect(
      result.s.credentials.find(
        (c) =>
          c.id === result.rows.find((r) => r.managed === id && r.service === 'legacy')!.credential,
      )?.restricted,
    ).toBe(id)
    const events =
      await db.$queryRaw`SELECT previous,current_value FROM inventory.event WHERE source='collection'`
    for (const term of [secret, username])
      expect(JSON.stringify({ events, result })).not.toContain(term)
  },
  60000,
)
