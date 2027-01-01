import { test, expect, describe } from 'bun:test'
import { randomUUID } from 'node:crypto'
const url = process.env.BACKUP_TEST_DATABASE_URL
const enabled =
  url &&
  new URL(url).pathname === '/backups_test' &&
  ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
if (enabled) {
  process.env.DATABASE_URL = url
  process.env.BACKUP_WORKER_TOKEN = 'test'.repeat(12)
  process.env.BACKUP_KEY_1 = '12'.repeat(32)
  process.env.BACKUP_KEY_VERSION = '1'
}
const suite = enabled ? describe : describe.skip
suite('device backups in disposable PostgreSQL', () => {
  test('handles replays, reads, retention and access boundaries', async () => {
    const { manage, plan, administration } = await import('../../src/lib/backups/admin')
    const { handleWorker } = await import('../../src/lib/backups/worker')
    const { handleReader } = await import('../../src/lib/backups/api')
    const { register, batch, complete, closeRun } = await import('../../src/lib/backups/ingest')
    const { fingerprint } = await import('../../src/lib/backups/storage')
    const { expire, syncPending } = await import('../../src/lib/backups/lifecycle')
    const { download, search, overview, history, results, compare } =
      await import('../../src/lib/backups/read')
    const { prisma } = await import('../../src/lib/prisma')
    const [database] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
    expect(database.name).toBe('backups_test')
    const group = randomUUID()
    const asset = await prisma.device.create({
      data: { name: group, serialNumber: group, vendor: 'Cisco', model: 'test', heightU: 1 },
    })
    const device = {
      name: 'test',
      site: group,
      platform: 'iosxe',
      asset: asset.id,
      stack: null,
      ip: '192.0.2.10',
      groups: [group],
      username: 'fake',
      password: 'for-test',
    }
    await manage('device', device)
    await manage('schedule', {
      group_name: group,
      profile: 'iosxe-configuration',
      enabled: false,
      zone: 'Asia/Jakarta',
      minute: 0,
      hours: 6,
      timeout: 30,
      concurrency: 2,
      retries: 0,
    })
    const schedule = (await administration()).schedules.find((s) => s.group_name === group)!
    await manage('manual', { schedule: schedule.id })
    const target = (await plan()).find((s) => s.id === schedule.id)!.devices[0]
    const run = (await administration()).schedules.find((s) => s.id === schedule.id)!.manual!
    const now = new Date().toISOString()
    const bytes = Buffer.from(
      JSON.stringify({
        schema: 1,
        schedule: schedule.id,
        profile: schedule.profile,
        started: now,
        devices: [target],
      }),
    )
    expect(await register(run, bytes)).toBe(201)
    expect(await register(run, bytes)).toBe(200)
    const text = 'hostname ' + group + '\r\nntp server 192.0.2.1\r\nend\r\n'
    const raw =
      'host: ' +
      target.ip +
      '\n\n### Command: show run\n' +
      text +
      '\n\n### Command: show start\n' +
      text +
      '\n'
    const data = Buffer.from(
      JSON.stringify({
        collected: now,
        unreachable: false,
        serial: group,
        digest: fingerprint(raw),
        results: [0, 1].map(() => ({ status: 'success', output: text })),
      }),
    )
    const finish = { schema: 1, parts: 2, digest: fingerprint(data) }
    const put = () => batch(run, target.id, 0, data.subarray(0, 10))
    expect((await Promise.all([put(), put()])).sort()).toEqual([200, 201])
    await expect(batch(run, target.id, 0, Buffer.from('bad'))).rejects.toThrow('Batch conflict')
    await expect(complete(run, target.id, finish)).rejects.toThrow('Missing batches')
    await batch(run, target.id, 1, data.subarray(10))
    expect(await complete(run, target.id, finish)).toBe(201)
    expect(await closeRun(run)).toBe(201)
    await syncPending()
    expect(
      (await prisma.inventoryConfig.findUnique({ where: { deviceId: asset.id } }))?.rawConfig,
    ).toEqual(text)
    expect((await overview()).find((d) => d.id === target.id)?.status).toBe('success')
    const capture = (await history(target.id, 0))[0].id
    expect(await (await download(capture, false)).text()).toEqual(raw)
    const rows = await results(target.id, true)
    expect(rows.length).toBe(2)
    expect((await compare({ left: rows[0], right: rows[1], raw: true })).length).toBe(1)
    expect((await search({ q: group, mode: 'latest' })).hits.length).toBe(2)
    const req = new Request('http://localhost/api/backups/admin')
    expect((await handleWorker(req, ['plan'])).status).toBe(401)
    expect((await handleReader(req, ['admin'], { id: 'test', role: 'member' })).status).toBe(403)
    expect((await handleReader(req, ['overview'], null)).status).toBe(401)
    expect(
      (await handleReader(req, ['captures', capture, 'download'], { id: 'test', role: 'member' }))
        .status,
    ).toBe(200)
    await prisma.$executeRaw`UPDATE backups.result SET expires=now() WHERE capture=${capture} AND ordinal=0`
    await expire()
    expect(await (await download(capture, false)).text()).toContain('[Expired: show run]')
    expect((await search({ q: group, mode: 'history' })).hits.length).toBe(1)
    await expire(capture)
    expect(await complete(run, target.id, finish)).toBe(200)
    expect((await search({ q: group, mode: 'history' })).hits.length).toBe(0)
    expect(await history(target.id, 0)).toHaveLength(0)
    // Deliver two captures in reverse chronological order, across partition boundaries.
    async function deliver(at: string, body: string) {
      const run = randomUUID()
      await register(
        run,
        Buffer.from(JSON.stringify({ ...JSON.parse(bytes.toString()), started: at })),
      )
      const original =
        'host: ' +
        target.ip +
        '\n\n### Command: show run\n' +
        body +
        '\n\n### Command: show start\n\n'
      const payload = Buffer.from(
        JSON.stringify({
          collected: at,
          serial: group,
          unreachable: false,
          digest: fingerprint(original),
          results: [
            { status: 'success', output: body },
            { status: 'failed', output: '' },
          ],
        }),
      )
      await batch(run, target.id, 0, payload)
      await complete(run, target.id, { schema: 1, parts: 1, digest: fingerprint(payload) })
      await closeRun(run)
      await syncPending()
    }
    await deliver('2020-02-02T03:00:00Z', 'hostname recent\nend')
    await deliver('2020-01-02T03:00:00Z', 'hostname old\nend')
    const timeline = await history(target.id, 0)
    expect(timeline.map((r) => r.status)).toEqual(['partial', 'partial'])
    expect((await results(target.id, true)).find((r) => r.command === 'show run')?.changed).toBe(
      true,
    )
    expect((await search({ mode: 'latest', device: target.id, q: 'old' })).hits.length).toBe(0)
    expect((await search({ mode: 'history', device: target.id, q: 'old' })).hits.length).toBe(1)
    expect(
      (
        await search({
          mode: 'operational',
          device: target.id,
          command: 'show run',
          from: '2020-01-01T00:00:00Z',
          to: '2020-03-01T00:00:00Z',
          q: 'recent',
        })
      ).hits.length,
    ).toBe(1)
    expect(
      (await prisma.inventoryConfig.findUnique({ where: { deviceId: asset.id } }))?.rawConfig,
    ).toBe(text)
    await expect(
      Promise.resolve(prisma.device.delete({ where: { id: asset.id } })),
    ).rejects.toThrow('Retire this asset')
    await prisma.device.update({ where: { id: asset.id }, data: { status: 'RETIRED' } })
    expect(
      (await prisma.inventoryConfig.findUnique({ where: { deviceId: asset.id } }))?.rawConfig,
    ).toBe(text)
    expect(await history(target.id, 0)).toHaveLength(2)
    // APIC binary access must be denied through both CLI and artifact routes.
    await manage('device', { ...device, asset: null, platform: 'apic' })
    await manage('schedule', { ...schedule, id: undefined, profile: 'apic', enabled: true })
    const snapshot = (await plan()).find((p) => p.group_name === group && p.profile === 'apic')!
    const apic = snapshot.devices[0]
    const job = randomUUID()
    const binary = Buffer.from([0, 255, 44, 21])
    await register(
      job,
      Buffer.from(
        JSON.stringify({
          schema: 1,
          schedule: snapshot.id,
          profile: 'apic',
          started: now,
          devices: [apic],
        }),
      ),
    )
    const upload = Buffer.from(
      JSON.stringify({
        collected: now,
        unreachable: false,
        serial: null,
        digest: fingerprint(binary),
        results: [{ status: 'success', output: binary.toString('base64') }],
      }),
    )
    await batch(job, apic.id, 0, upload)
    await complete(job, apic.id, { schema: 1, parts: 1, digest: fingerprint(upload) })
    await closeRun(job)
    const file = (await history(apic.id, 0))[0].id
    expect(
      (await handleReader(req, ['captures', file, 'output', '0'], { id: 'test', role: 'member' }))
        .status,
    ).toBe(404)
    expect(
      (await handleReader(req, ['captures', file, 'download'], { id: 'test', role: 'member' }))
        .status,
    ).toBe(403)
    expect(Buffer.from(await (await download(file, true)).arrayBuffer())).toEqual(binary)
    await manage('schedule', { ...snapshot, enabled: false })
  }, 30000)
})
