import { test, expect } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, utimesSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const url = process.env.BACKUP_TEST_DATABASE_URL
const local =
  url &&
  new URL(url).pathname === '/backups_test' &&
  ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
const suite = local ? test : test.skip

suite(
  'Linux archive import, repeat, verify, access controls and retention isolation',
  async () => {
    process.env.DATABASE_URL = url!
    process.env.BACKUP_KEY_1 = '12'.repeat(32)
    process.env.BACKUP_KEY_VERSION = '1'
    process.env.BACKUP_IMPORT_TOKEN = randomUUID()
    const { prisma } = await import('../../src/lib/prisma')
    const [db] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
    expect(db.name).toBe('backups_test')
    const { handleImport, migrationStatus } = await import('../../src/lib/backups/migration')
    const { handleReader } = await import('../../src/lib/backups/api')
    const { history, overview, results, download, search } =
      await import('../../src/lib/backups/read')
    const { expire } = await import('../../src/lib/backups/lifecycle')
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (req) => handleImport(req, new URL(req.url).pathname.split('/').at(-1)!),
    })
    const temp = mkdtempSync(join(tmpdir(), 'netroku-integration-'))
    try {
      const root = join(temp, 'archive')
      const state = join(temp, 'state.sqlite')
      const source = randomUUID()
      const day = '2026-07-27_BACKUP-CONFIG'
      const site = join(root, day, 'DCI')
      const apic = join(root, day, 'APIC')
      mkdirSync(site, { recursive: true })
      mkdirSync(apic)
      const text =
        'host: 192.0.2.1\r\n\r\n### Command: show run\r\nhostname ' +
        source +
        '\r\nend\r\n\r\n### Command: show logg\r\nhello\r\n\r\n### Command: show logg\r\nhello'
      writeFileSync(join(site, 'lab.txt'), text)
      utimesSync(join(site, 'lab.txt'), new Date(), new Date('2026-07-26T18:00:00Z'))
      writeFileSync(join(site, 'failed.txt'), 'host: 192.0.2.2\nError: Connection failed\n')
      const binary = gzipSync('snapshot')
      writeFileSync(join(apic, 'lab-ce2_DailyAutoBackup-2026-07-27T10-00-00.tar.gz'), binary)
      async function run(...args: string[]) {
        const proc = Bun.spawn(
          [
            process.env.IMPORT_PYTHON || 'python3',
            'automation/import_backups.py',
            ...args,
            '--source',
            source,
          ],
          {
            env: { ...process.env, BACKUP_IMPORT_URL: String(server.url) },
            stderr: 'pipe',
            stdout: 'pipe',
          },
        )
        const [status, out, err] = await Promise.all([
          proc.exited,
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ])
        if (status) throw Error(out + err)
        return JSON.parse(out.trim().split('\n').at(-1)!)
      }
      expect((await run('import', root, '--state', state)).imported).toBe(3)
      expect((await run('resume', '--state', state)).skipped).toBe(3)
      expect((await run('import', root, '--state', state + '.new')).skipped).toBe(3)
      writeFileSync(join(site, 'other.txt'), text)
      expect((await run('import', root, '--state', state)).imported).toBe(1)
      expect((await run('verify', '--state', state)).verified).toBe(4)
      const job = (await migrationStatus()).jobs.find((row) => row.progress.source === source)
      expect(job?.progress.verified).toBe(4)
      expect((await handleImport(new Request('http://localhost'), 'missing')).status).toBe(401)
      expect(
        (
          await handleReader(new Request('http://localhost'), ['admin', 'migration'], {
            id: 'member',
            role: 'member',
          })
        ).status,
      ).toBe(403)
      const captures = await prisma.$queryRaw<
        {
          id: string
          name: string
          device: string
          platform: string
          status: string
          sync: string | null
        }[]
      >`SELECT c.* FROM backups.capture c JOIN backups.import_receipt r ON r.capture=c.id JOIN backups.import_job j ON j.id=r.job WHERE j.progress->>'source'=${source}`
      expect(captures).toHaveLength(4)
      expect(captures.every((c) => c.sync === null)).toBe(true)
      expect(captures.find((c) => c.name === 'failed')?.status).toBe('failed')
      const first = captures.find((c) => c.name === 'lab' && c.platform === 'archive')!
      const second = captures.find((c) => c.name === 'other')!
      await expire()
      expect(await (await download(first.id, false)).text()).toBe(text)
      expect(await results(first.id, false)).toHaveLength(3)
      expect(new Date((await history(first.device, 0))[0].collected).toISOString()).toBe(
        '2026-07-26T18:00:00.000Z',
      )
      expect((await history(second.device, 0))[0].archive_date).toBe('2026-07-27')
      expect((await overview()).find((d) => d.id === second.device)?.archive).toBe(true)
      expect((await migrationStatus()).conflicts.some((c) => c.id === first.device)).toBe(true)
      expect((await search({ q: source, mode: 'history' })).hits.length).toBe(2)
      const snap = captures.find((c) => c.name === 'lab' && c.id !== first.id)!
      await expect(download(snap.id, false)).rejects.toThrow('Administrator')
      expect(Buffer.from(await (await download(snap.id, true)).arrayBuffer())).toEqual(binary)
      await expire(first.id)
      expect((await run('import', root, '--state', state + '.fresh')).skipped).toBe(4)
      expect(await history(first.device, 0)).toHaveLength(0)
      expect(await (await download(second.id, false)).text()).toBe(text)
      // Two equal multi-command files in one batch plus repeated and empty sections.
      const full = Array.from(
        { length: 98 },
        (_, i) =>
          '### Command: show inv\n' + (i === 0 ? '' : source + '-' + i + '\n' + 'x'.repeat(4096)),
      ).join('\n\n')
      for (let i = 0; i < 16; i++)
        writeFileSync(
          join(site, 'multi-' + i + '.txt'),
          'host: 192.0.2.' + (10 + i) + '\n\n' + full + '\n',
        )
      const bulk = await run(
        'import',
        root,
        '--date',
        '2026-07-27',
        '--site',
        'DCI',
        '--state',
        state,
      )
      expect(bulk.imported).toBe(16)
      expect(bulk.unique).toBeLessThan(bulk.original / 10)
      expect((await run('verify', root, '--site', 'APIC', '--state', state)).verified).toBe(1)
    } finally {
      server.stop(true)
      rmSync(temp, { recursive: true, force: true })
    }
  },
  60000,
)
