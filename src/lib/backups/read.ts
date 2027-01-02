import { diffLines } from 'diff'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { assemble } from './ingest'
import {
  check,
  fingerprint,
  id,
  normalize,
  open,
  safeHeaders,
  unpack,
  type Stored,
} from './storage'

export type CaptureRow = {
  managed: string | null
  managed_name: string | null
  hardware: string | null
  id: string
  device: string
  name: string
  site: string
  platform: string
  collected: string
  status: string
  run: string
  profile: string
  version: number
  run_status: string
  archive_path: string | null
  archive_date: string | null
  partial: boolean
}
export type ResultRow = {
  capture: string
  ordinal: number
  command: string
  collected: string
  status: string
  expired: boolean
  size: number | null
  archive_date: string | null
  latest_status: string
  latest_attempt: string
  changed: boolean | null
}
export type Reference = Pick<ResultRow, 'capture' | 'ordinal'>
const ref = z.object({ capture: id, ordinal: z.int().min(0).max(999) })

export async function overview() {
  return prisma.$queryRaw<
    {
      id: string
      name: string
      site: string
      platform: string
      asset: string | null
      stack: string | null
      status: string | null
      attempt: string | null
      archive_date: string | null
      archive: boolean
      configured_day: string | null
      changed_day: string | null
      configured: string | null
      changed: string | null
    }[]
  >`
 SELECT d.id,d.name,d.site,d.platform,d.archive,a.archive_date::text,d.asset,d.stack,a.status,a.collected attempt,history.configured,history.changed,history.configured_day,history.changed_day
 FROM backups.device d LEFT JOIN LATERAL(
 SELECT status,collected,archive_date FROM backups.capture WHERE device=d.id AND removed IS NULL ORDER BY collected DESC,id DESC LIMIT 1
 ) a ON true LEFT JOIN LATERAL(
 SELECT max(collected) configured,max(collected) FILTER(WHERE prev IS NOT NULL AND prev<>normalized) changed,
 (array_agg(capture_day ORDER BY collected DESC))[1] configured_day,
 (array_agg(capture_day ORDER BY collected DESC) FILTER(WHERE prev IS NOT NULL AND prev<>normalized))[1] changed_day FROM (
 SELECT r.collected,c.archive_date::text AS capture_day,normalized,lag(normalized) OVER(ORDER BY r.collected,capture,ordinal) prev FROM backups.result r
 JOIN backups.capture c ON c.id=r.capture AND c.collected=r.collected
 WHERE r.device=d.id AND command='show run' AND normalized IS NOT NULL) t
 ) history ON true ORDER BY d.site,d.name`
}

export async function history(
  device: string | null,
  offset: number,
  managed: string | null = null,
) {
  return prisma.$queryRaw<
    CaptureRow[]
  >`SELECT m.id managed,m.name managed_name,d."serialNumber" hardware,c.archive_path,c.archive_date::text,c.id,c.device,c.name,c.site,c.platform,c.collected,c.status,c.run,p.name AS profile,p.version,j.status AS run_status,
 EXISTS(SELECT FROM backups.result r WHERE r.capture=c.id AND r.collected=c.collected AND r.removed IS NOT NULL) partial
 FROM backups.capture c JOIN backups.run j ON j.id=c.run JOIN backups.profile p ON p.id=j.profile
 LEFT JOIN inventory.capture_owner o ON o.capture=c.id
 LEFT JOIN inventory.redirect mr ON mr.entity='managed' AND mr.old_id=o.managed
 LEFT JOIN inventory.managed m ON m.id=coalesce(mr.survivor,o.managed)
 LEFT JOIN inventory.redirect ar ON ar.entity='device' AND ar.old_id=o.asset
 LEFT JOIN device d ON d.id=coalesce(ar.survivor,o.asset)
 WHERE (${managed}::text IS NULL OR m.id=${managed}) AND c.removed IS NULL AND (${device}::text IS NULL OR c.device=${device})
 ORDER BY c.collected DESC,c.id DESC LIMIT 50 OFFSET ${offset}`
}

export async function results(key: string, latest: boolean) {
  return prisma.$queryRaw<ResultRow[]>`WITH ranked AS (
 SELECT r.*,c.archive_date::text,first_value(r.status) OVER recent latest_status,first_value(r.collected) OVER recent latest_attempt,row_number() OVER(PARTITION BY r.command ORDER BY (r.status='success') DESC,r.collected DESC,r.capture DESC,r.ordinal DESC) AS priority
 FROM backups.result r JOIN backups.capture c ON c.id=r.capture AND c.collected=r.collected
 WHERE c.removed IS NULL AND CASE WHEN ${latest} THEN r.device=${key} ELSE r.capture=${key} END
 WINDOW recent AS (PARTITION BY r.command ORDER BY r.collected DESC,r.capture DESC,r.ordinal DESC))
 SELECT r.archive_date,r.capture,r.ordinal,r.command,r.collected,r.status,r.latest_status,r.latest_attempt,r.removed IS NOT NULL expired,b.size,
 CASE WHEN r.normalized IS NOT NULL THEN r.normalized <> (SELECT prev.normalized FROM backups.result prev
 WHERE prev.device=r.device AND prev.command=r.command AND prev.normalized IS NOT NULL AND (prev.collected,prev.capture,prev.ordinal)<(r.collected,r.capture,r.ordinal)
 ORDER BY prev.collected DESC,prev.capture DESC,prev.ordinal DESC LIMIT 1) END changed
 FROM ranked r LEFT JOIN backups.content b ON b.hash=r.hash WHERE NOT ${latest} OR priority=1 ORDER BY r.ordinal,r.command`
}

async function content(input: Reference) {
  const { capture, ordinal } = ref.parse(input)
  const [r] = await prisma.$queryRaw<
    (Stored & { device: string; command: string; exclusions: string[] })[]
  >`
 SELECT b.hash,b.payload,r.device,r.command,p.exclusions FROM backups.result r JOIN backups.content b ON b.hash=r.hash
 JOIN backups.capture c ON c.id=r.capture AND c.collected=r.collected JOIN backups.run j ON j.id=c.run JOIN backups.profile p ON p.id=j.profile
 WHERE c.id=${capture} AND c.platform<>'apic' AND c.removed IS NULL AND r.ordinal=${ordinal}`
  check(r, 'Output unavailable', 404)
  return { ...r, text: (await unpack(r)).toString() }
}
export async function output(input: Reference) {
  return { text: (await content(input)).text }
}
export async function compare(input: unknown) {
  const { left, right, raw } = z.object({ left: ref, right: ref, raw: z.boolean() }).parse(input)
  const [a, b] = await Promise.all([content(left), content(right)])
  check(
    a.device === b.device &&
      (a.command === b.command ||
        [a.command, b.command].every((c) => ['show run', 'show start'].includes(c))),
    'Choose the same command or running and startup configurations for one device',
  )
  check(a.text.length + b.text.length <= 5000000, 'Comparison exceeds 5 million characters', 413)
  const prepare = (value: string) => (raw ? value : normalize(value, b.exclusions))
  const lines = diffLines(prepare(a.text), prepare(b.text), { timeout: 1500, maxEditLength: 5000 })
  check(lines, 'Comparison too large. Download the captures to compare offline.', 422)
  return lines
}

export async function download(key: string, admin: boolean) {
  const [c] = await prisma.$queryRaw<
    { platform: string; digest: string; framing: Uint8Array }[]
  >`SELECT platform,digest,framing FROM backups.capture WHERE id=${key} AND removed IS NULL`
  check(c, 'Capture not found', 404)
  const apic = c.platform === 'apic'
  check(!apic || admin, 'Administrator access required', 403)
  check(c.framing, 'No artifact collected', 404)
  const rows = await prisma.$queryRaw<
    (Stored & { command: string; status: string })[]
  >`SELECT r.command,r.status,b.hash,b.payload FROM backups.result r LEFT JOIN backups.content b ON b.hash=r.hash WHERE r.capture=${key} ORDER BY ordinal`
  check(
    rows.length && (!apic || (rows[0].status === 'success' && rows[0].hash)),
    'Artifact unavailable',
    410,
  )
  const frame = JSON.parse((await open(c.framing, 'frame:' + key)).toString()) as string[]
  const partial = rows.some((r) => !r.hash)
  const parts = await Promise.all(
    rows.map((r) => (r.hash ? unpack(r) : Buffer.from('[Expired: ' + r.command + ']'))),
  )
  const file = assemble(frame, parts)
  if (!partial) check(fingerprint(file) === c.digest, 'Original integrity check failed', 500)
  const name = key + (apic ? '.tar.gz' : partial ? '.partial.txt' : '.txt')
  return new Response(new Uint8Array(file), {
    headers: {
      ...safeHeaders,
      'Content-Disposition': 'attachment; filename="' + name + '"',
      'Content-Type': 'application/octet-stream',
    },
  })
}

const searchInput = z.object({
  q: z.string().trim().min(1).max(200),
  device: id.optional(),
  site: z.string().max(128).optional(),
  command: z.string().max(128).optional(),
  mode: z.enum(['latest', 'history', 'operational']),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  offset: z.int().nonnegative().default(0),
})
type Hit = {
  archive_date: string | null
  capture: string
  ordinal: number
  name: string
  site: string
  command: string
  collected: string
}
export async function search(body: unknown) {
  const {
    q,
    device = null,
    site = null,
    command = null,
    mode,
    from,
    to,
    offset,
  } = searchInput.parse(body)
  const start = from ? new Date(from) : null,
    end = to ? new Date(to) : null
  if (mode === 'operational') {
    check(command && start && end && end > start, 'Choose a command and date range')
    const rows = await prisma.$queryRaw<
      (Hit & { size: number })[]
    >`SELECT c.archive_date::text,r.capture,r.ordinal,c.name,c.site,r.command,r.collected,b.size
 FROM backups.result r JOIN backups.capture c ON c.id=r.capture JOIN backups.content b ON b.hash=r.hash
 WHERE r.command=${command} AND c.platform<>'apic' AND r.collected>=${start} AND r.collected<${end}
 AND (${device}::text IS NULL OR c.device=${device}) AND (${site}::text IS NULL OR c.site=${site})
 ORDER BY r.collected DESC,r.capture,r.ordinal LIMIT 101 OFFSET ${offset}`
    const hits: Hit[] = []
    let scanned = 0,
      total = 0
    for (const row of rows) {
      if (scanned === 100 || total >= 32 * 1024 * 1024) break
      if ((await output(row)).text.toLowerCase().includes(q.toLowerCase())) hits.push(row)
      total += row.size
      scanned++
    }
    return { hits, scanned, next: rows.length > scanned ? offset + scanned : null }
  }
  const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'
  const hits = await prisma.$queryRaw<
    Hit[]
  >`SELECT c.archive_date::text,r.capture,r.ordinal,c.name,c.site,r.command,r.collected
 FROM backups.document d JOIN backups.result r ON r.hash=d.hash JOIN backups.capture c ON c.id=r.capture
 WHERE d.body ILIKE ${pattern} AND r.normalized IS NOT NULL AND c.removed IS NULL AND c.platform<>'apic'
 AND (${device}::text IS NULL OR c.device=${device}) AND (${site}::text IS NULL OR c.site=${site})
 AND (${command}::text IS NULL OR r.command=${command}) AND (${start}::timestamptz IS NULL OR r.collected>=${start}) AND (${end}::timestamptz IS NULL OR r.collected<${end})
 AND (${mode}='history' OR NOT EXISTS (SELECT FROM backups.result n WHERE n.device=r.device AND n.command=r.command AND n.normalized IS NOT NULL
 AND (n.collected,n.capture,n.ordinal)>(r.collected,r.capture,r.ordinal)))
 ORDER BY r.collected DESC,r.capture,r.ordinal LIMIT 51 OFFSET ${offset}`
  return { hits: hits.slice(0, 50), next: hits.length > 50 ? offset + 50 : null, scanned: null }
}
