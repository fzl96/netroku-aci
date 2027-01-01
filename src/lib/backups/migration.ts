import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { bounded, check, failure, fingerprint, id, label, safeHeaders } from './storage'
import { download } from './read'
import { importFiles, missing } from './archive'

const count = z.int().nonnegative()
const progress = z.strictObject({
  source: id,
  mode: z.enum(['import', 'verify']),
  state: z.enum(['running', 'complete', 'interrupted']),
  total: count,
  imported: count,
  failed: count,
  skipped: count,
  verified: count,
  original: count,
  unique: count,
  stored: count,
  day: z.iso.date().nullable(),
  site: label.nullable(),
  elapsed: z.number().nonnegative(),
})
type Job = { id: string; updated: string; started: string; progress: z.infer<typeof progress> }
export async function migrationStatus() {
  const [jobs, conflicts] = await Promise.all([
    prisma.$queryRaw<Job[]>`SELECT * FROM backups.import_job ORDER BY updated DESC LIMIT 20`,
    prisma.$queryRaw<
      { id: string; site: string; name: string; ip: string | null }[]
    >`SELECT id,site,name,host(ip) ip FROM backups.device WHERE archive AND review ORDER BY site,name,ip`,
  ])
  return { jobs, conflicts }
}

async function verify(input: unknown) {
  const { keys } = z
    .strictObject({
      keys: z
        .array(z.string().regex(/^[0-9a-f]{64}$/))
        .min(1)
        .max(16),
    })
    .parse(input)
  const rows = await prisma.$queryRaw<
    { key: string; capture: string; digest: string }[]
  >`SELECT r.source_key AS key,r.capture,c.digest FROM backups.import_receipt r JOIN backups.capture c ON c.id=r.capture WHERE r.source_key=ANY(${keys}::text[]) AND c.removed IS NULL`
  const verified = []
  for (const row of rows) {
    const file = await download(row.capture, true)
    if (fingerprint(new Uint8Array(await file.arrayBuffer())) === row.digest) verified.push(row.key)
  }
  return { verified }
}

export async function handleImport(req: Request, action: string) {
  try {
    const secret = process.env.BACKUP_IMPORT_TOKEN
    check(
      secret && secret.length >= 32 && secret !== process.env.BACKUP_WORKER_TOKEN,
      'Importer disabled',
      503,
    )
    const token = Buffer.from(req.headers.get('authorization') ?? '')
    const expected = Buffer.from('Bearer ' + secret)
    check(token.length === expected.length && timingSafeEqual(expected, token), 'Unauthorized', 401)
    check(req.method === 'POST' && req.headers.get('content-type')?.startsWith('application/json'))
    const input = JSON.parse(
      (await bounded(req, (action === 'files' ? 96 : 2) * 1024 * 1024)).toString(),
    )
    let result
    if (action === 'progress') {
      const status = z.strictObject({ job: id, progress }).parse(input)
      await prisma.$executeRaw`INSERT INTO backups.import_job(id,progress) VALUES(${status.job},${JSON.stringify(status.progress)}::jsonb)
 ON CONFLICT(id) DO UPDATE SET progress=excluded.progress,updated=now()`
      result = { ok: true }
    } else if (action === 'missing') result = await missing(input)
    else if (action === 'files') result = await importFiles(input)
    else if (action === 'verify') result = await verify(input)
    else check(false, 'Unknown import action', 404)
    return Response.json(result, { headers: safeHeaders })
  } catch (e) {
    return failure(e)
  }
}
