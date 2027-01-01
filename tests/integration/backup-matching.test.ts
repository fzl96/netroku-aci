import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import type { inventoryMatches } from '../../src/lib/backups/matching'

const url = process.env.BACKUP_TEST_DATABASE_URL
const local =
  url &&
  new URL(url).pathname === '/backups_test' &&
  ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
const suite = local ? test : test.skip

suite(
  'imported history links only to confirmed Inventory owners',
  async () => {
    process.env.DATABASE_URL = url!
    process.env.BACKUP_KEY_1 = '12'.repeat(32)
    process.env.BACKUP_KEY_VERSION = '1'
    const { prisma } = await import('../../src/lib/prisma')
    const [db] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
    expect(db.name).toBe('backups_test')
    const { handleReader } = await import('../../src/lib/backups/api')
    const { overview, history } = await import('../../src/lib/backups/read')
    const { importFiles } = await import('../../src/lib/backups/archive')
    const { fingerprint } = await import('../../src/lib/backups/storage')
    const site = randomUUID()
    const ip = (host: number) =>
      `10.${parseInt(site.slice(0, 2), 16)}.${parseInt(site.slice(2, 4), 16)}.${host}`
    const ipv6 = `2001:db8:${site.slice(0, 4)}:${site.slice(4, 8)}`
    const device = (name: string, managementIp: string, deviceStackId?: string) =>
      prisma.device.create({
        data: {
          name: site + name,
          managementIp,
          serialNumber: randomUUID(),
          vendor: 'Cisco',
          model: 'test',
          heightU: 1,
          deviceStackId,
        },
      })
    const call = (body?: unknown, role = 'admin') =>
      handleReader(
        new Request(
          'http://localhost/api/backups/admin/matching',
          body
            ? {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-netroku-action': 'backups' },
                body: JSON.stringify(body),
              }
            : {},
        ),
        ['admin', 'matching'],
        { id: site, role },
      )
    async function report() {
      const res = await call()
      expect(res.status).toBe(200)
      const data = (await res.json()) as Awaited<ReturnType<typeof inventoryMatches>>
      const find = (name: string) => data.rows.find((r) => r.name === site + name)!
      return { ...data, find }
    }
    await prisma.$executeRaw`INSERT INTO backups.import_job(id,progress) VALUES(${site},'{}')`
    async function upload(rows: [string, string | null][], day = '2026-07-27') {
      const output = Buffer.from('hostname ' + site + '\n')
      const digest = fingerprint(output)
      await importFiles({
        job: site,
        source: site,
        uploads: { [digest]: Buffer.from(await Bun.zstdCompress(output)).toString('base64') },
        files: rows.map(([suffix, ip]) => ({
          name: site + suffix,
          ip,
          day,
          site,
          kind: 'cli',
          digest,
          path: day + '_BACKUP-CONFIG/' + site + '/' + site + suffix + '.txt',
          collected: null,
          frame: ['', ''],
          sections: [{ command: 'show run', status: 'success', size: output.length, hash: digest }],
        })),
      })
    }
    const member = await prisma.deviceStack.create({ data: { name: site + 'stack' } })
    const standalone = await device('auto', ip(1))
    const stacked = await device('member', ip(2), member.id)
    await device('mixed', ip(3), member.id)
    await device('duplicate', ip(4))
    await device('duplicate', ip(5))
    await device('name', ip(6))
    await device('unknown', ip(7))
    await device('overlap', ip(8))
    await device('west', ip(11), member.id)
    await device('east', ip(12), member.id)
    await device('split', ip(13))
    await device('other', ip(14))
    await upload([
      ['auto', ip(1)],
      ['member', ip(2)],
      ['duplicate', ip(4)],
      ['name', null],
      ['ip', ip(7)],
      ['missing', null],
      ['one', ip(10)],
      ['two', ipv6 + '::1'],
      ['overlap', ip(8)],
      ['alias', ip(8)],
      ['west', ip(12)],
      ['split', ip(14)],
    ])
    // Two archive identities can share the same Inventory stack.
    await upload([['mixed', ip(3)]])
    const a = await report()
    expect(a.find('mixed').current).toBe('stack:' + member.id)
    expect(a.find('auto').current).toBe('asset:' + standalone.id)
    expect(a.find('member').current).toBe('stack:' + member.id)
    expect(a.owners.some((o) => o.asset === stacked.id)).toBe(false)
    expect(a.find('duplicate').status).toBe('review')
    expect(a.find('name').reason).toBe('Hostname only')
    expect(a.find('ip').reason).toBe('IP only')
    expect(a.find('missing').status).toBe('unmatched')
    expect(a.find('overlap').reason).toBe('Overlapping archive identities')
    expect(a.find('west').reason).toBe('Different stack records')
    expect(a.find('split').reason).toBe('Multiple Inventory owners')
    const one = await device('ONE', ip(10))
    const two = await device('two', ipv6 + ':0:0:0:1')
    const preview = await report()
    expect(preview.find('one').status).toBe('ready')
    expect(preview.find('two').status).toBe('ready')
    expect((await call(undefined, 'member')).status).toBe(403)
    const bulk = { action: 'bulk', token: preview.token }
    expect((await call(bulk, 'member')).status).toBe(403)
    await prisma.device.update({ where: { id: two.id }, data: { managementIp: null } })
    expect((await call(bulk)).status).toBe(409)
    expect((await report()).find('one').current).toBeNull()
    await prisma.device.update({ where: { id: two.id }, data: { managementIp: ipv6 + '::1' } })
    const response = await call(bulk)
    expect(response.status).toBe(200)
    expect((await response.json()).updated).toBeGreaterThanOrEqual(2)
    const after = await report()
    expect(after.find('one').current).toBe('asset:' + one.id)
    expect(after.find('two').current).toBe('asset:' + two.id)
    expect(after.find('duplicate').current).toBeNull()
    expect(after.find('west').current).toBeNull()
    expect(after.find('overlap').current).toBeNull()
    expect(after.find('split').current).toBeNull()
    expect((await call(bulk)).status).toBe(409)

    const manual = {
      action: 'set',
      id: a.find('missing').id,
      previous: null,
      owner: 'stack:' + member.id,
    }
    expect((await call({ ...manual, owner: 'asset:' + stacked.id })).status).toBe(409)
    expect((await call(manual)).status).toBe(200)
    expect((await call(manual)).status).toBe(409)
    const correction = { ...manual, previous: manual.owner, owner: 'asset:' + one.id }
    expect((await call(correction)).status).toBe(200)
    expect((await overview()).find((d) => d.id === manual.id)?.asset).toBe(one.id)
    const unlink = {
      action: 'set',
      id: a.find('auto').id,
      previous: 'asset:' + standalone.id,
      owner: null,
    }
    expect((await call(unlink)).status).toBe(200)
    await upload(
      [
        ['auto', ip(1)],
        ['missing', null],
      ],
      '2026-07-28',
    )
    expect((await report()).find('auto').current).toBeNull()
    expect((await report()).find('missing').current).toBe('asset:' + one.id)
    expect(await history(manual.id, 0)).toHaveLength(2)
    const live = randomUUID()
    await prisma.$executeRaw`INSERT INTO backups.device(id,name,site,ip,platform,credentials)
    VALUES(${live},'test',${site},'192.0.2.1','iosxe','test')`
    expect((await call({ ...manual, id: live })).status).toBe(404)
    const [checks] = await prisma.$queryRaw<
      { bad: number }[]
    >`SELECT count(*)::int AS bad FROM backups.capture
    WHERE site=${site} AND sync IS NOT NULL`
    expect(checks.bad).toBe(0)
  },
  30000,
)
