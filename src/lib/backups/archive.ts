import * as zlib from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { assemble } from './ingest'
import { linkNewArchives } from './matching'
import {
  category,
  check,
  fingerprint,
  id,
  label,
  normalize,
  seal,
  unpack,
  type Stored,
  type Tx,
} from './storage'

const sha = z.string().regex(/^[0-9a-f]{64}$/)
const section = z.strictObject({
  command: label,
  hash: sha,
  status: z.enum(['success', 'failed', 'unsupported', 'timeout']),
  size: z
    .int()
    .min(0)
    .max(64 * 1024 * 1024),
})
const file = z.strictObject({
  path: z
    .string()
    .max(1024)
    .regex(/^\d{4}-\d\d-\d\d_BACKUP-CONFIG\/[^/]+\/[^/]+$/),
  name: label,
  site: label,
  ip: z.ipv4().or(z.ipv6()).nullable(),
  day: z.iso.date(),
  collected: z.iso.datetime().nullable(),
  kind: z.enum(['cli', 'apic', 'failure']),
  digest: sha,
  frame: z.array(z.string()).max(1001),
  sections: z.array(section).min(1).max(1000),
})
type FileInput = z.infer<typeof file>
const manifest = z.strictObject({
  job: id,
  source: id,
  files: z.array(file).min(1).max(16),
  uploads: z.record(sha, z.string()),
})
export const sourceKey = (source: string, path: string, digest: string) =>
  fingerprint([source, path, digest].join('\0'))

function validate(f: FileInput) {
  const [folder, site, filename] = f.path.split('/')
  check(
    folder === f.day + '_BACKUP-CONFIG' &&
      site === f.site &&
      f.frame.length === f.sections.length + 1,
    'Invalid file metadata',
  )
  const binary = f.kind === 'apic'
  check(
    binary
      ? site.toUpperCase() === 'APIC' &&
          filename.endsWith('.gz') &&
          f.sections.length === 1 &&
          f.sections[0].command === 'snapshot' &&
          f.frame.every((s) => !s)
      : filename.toLowerCase().endsWith('.txt') &&
          f.sections.every((s) => s.command !== 'snapshot'),
    'Invalid artifact type',
  )
  if (f.collected) {
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' }).format(
      new Date(f.collected),
    )
    check(day === f.day, 'Capture date mismatch')
  }
}
export async function missing(input: unknown) {
  const { hashes, keys, binary } = z
    .strictObject({
      binary: z.boolean(),
      hashes: z.array(sha).max(16000),
      keys: z.array(sha).max(16),
    })
    .parse(input)
  const [known, done] = await Promise.all([
    prisma.$queryRaw<
      { hash: string }[]
    >`SELECT b.hash FROM backups.content b WHERE hash=ANY(${hashes}::text[])
      AND EXISTS (SELECT FROM backups.result r WHERE r.hash=b.hash AND (r.category='apic')=${binary})`,
    prisma.$queryRaw<
      { key: string }[]
    >`SELECT source_key key FROM backups.import_receipt WHERE source_key=ANY(${keys}::text[])`,
  ])
  return { known: known.map((r) => r.hash), done: done.map((r) => r.key) }
}

async function identity(tx: Tx, source: string, f: FileInput) {
  const device =
    'archive-' +
    fingerprint(
      [source, f.site, f.name.toLowerCase(), f.ip || '', f.kind === 'apic' ? 'apic' : 'cli'].join(
        '\0',
      ),
    )
  const platform = f.kind === 'apic' ? 'apic' : 'archive'
  const created = await tx.$executeRaw`INSERT INTO backups.device(id,name,site,ip,platform,archive)
 VALUES(${device},${f.name},${f.site},${f.ip}::inet,${platform},true) ON CONFLICT DO NOTHING`
  if (created) {
    // Preserve all candidates. Never grant access to a live collector or infer ownership from an IP.
    await tx.$executeRaw`UPDATE backups.device d SET review=true WHERE d.archive AND d.site=${f.site}
 AND (d.id=${device} OR lower(d.name)=lower(${f.name}) OR d.ip=${f.ip}::inet)
 AND EXISTS(SELECT FROM backups.device other WHERE other.id<>${device} AND other.site=${f.site}
 AND (lower(other.name)=lower(${f.name}) OR other.ip=${f.ip}::inet))`
  }
  return { device, platform, created }
}

async function saveFile(
  tx: Tx,
  job: string,
  source: string,
  f: FileInput,
  parts: Map<string, Buffer>,
) {
  const key = sourceKey(source, f.path, f.digest)

  const bytes = f.sections.map((s) => {
    const b = parts.get(s.hash)
    check(b && b.length === s.size, 'Missing or invalid content. Retry the batch.', 409)
    return b
  })
  check(fingerprint(assemble(f.frame, bytes)) === f.digest, 'File checksum mismatch', 422)
  const { device, platform, created } = await identity(tx, source, f)
  const collected = new Date(f.collected ?? f.day + 'T00:00:00+07:00')
  const capture = randomUUID()
  const frame = await seal(Buffer.from(JSON.stringify(f.frame)), 'frame:' + capture)
  const ok = f.sections.some((s) => s.status === 'success')
  const status =
    f.kind === 'failure' || !ok
      ? 'failed'
      : f.sections.some((s) => ['failed', 'timeout'].includes(s.status))
        ? 'partial'
        : 'success'
  const profile = platform === 'apic' ? 'archive-apic' : 'archive-cli'
  await tx.$queryRaw`SELECT 1 FROM backups.ensure_month(${collected}::timestamptz)`
  await tx.$executeRaw`INSERT INTO backups.run(id,profile,started,finished,status,expected,fingerprint)
 VALUES(${key},${profile},${collected},${collected},${status},'[]',${key})`
  await tx.$executeRaw`INSERT INTO backups.capture(id,run,device,name,site,platform,collected,status,digest,framing,archive_path,archive_date)
 VALUES(${capture},${key},${device},${f.name},${f.site},${platform},${collected},${status},${f.digest},${frame},${f.path},${f.collected ? null : f.day}::date)`
  const docs = new Map<string, string>()
  const entries = f.sections.map((s, i) => {
    const command =
      s.command === 'show running-config'
        ? 'show run'
        : s.command === 'show startup-config'
          ? 'show start'
          : s.command
    const kind = category(command)
    let normalized: string | null = null
    if (kind === 'configuration' && s.status === 'success') {
      const body = bytes[i].toString().replaceAll('\0', '')
      docs.set(s.hash, body)
      normalized = fingerprint(normalize(body))
    }
    return Prisma.sql`(${capture},${collected},${device},${i},${command},${kind},${s.status},${s.hash},${normalized})`
  })
  // No expiry or compliance writes for imported files.
  await tx.$executeRaw`INSERT INTO backups.result(capture,collected,device,ordinal,command,category,status,hash,normalized)
 VALUES ${Prisma.join(entries)}`
  for (const [hash, body] of docs)
    await tx.$executeRaw`INSERT INTO backups.document VALUES(${hash},${body}) ON CONFLICT DO NOTHING`
  await tx.$executeRaw`INSERT INTO backups.import_receipt(source_key,capture,job) VALUES(${key},${capture},${job})`
  return created ? device : null
}

export async function importFiles(input: unknown) {
  const { job, source, files, uploads } = manifest.parse(input)
  const sections = files.flatMap((f) => f.sections)
  check(
    sections.reduce((sum, s) => sum + s.size, 0) <= 64 * 1024 * 1024,
    'Batch exceeds 64 MiB',
    413,
  )
  files.forEach(validate)
  check(
    files.every((f) => (f.kind === 'apic') === (files[0].kind === 'apic')),
    'Separate binary and text uploads',
  )
  const wanted = new Map(sections.map((s) => [s.hash, s.size]))
  const binary = new Set(files.filter((f) => f.kind === 'apic').map((f) => f.sections[0].hash))
  const parts = new Map<string, Buffer>()
  const blobs = new Map<string, Prisma.Sql>()
  for (const [hash, encoded] of Object.entries(uploads)) {
    check(wanted.has(hash), 'Unexpected content')
    const payload = Buffer.from(encoded, 'base64')
    let raw: Buffer = payload
    if (!binary.has(hash)) {
      try {
        // The deployed Bun exposes bounded Zstandard decoding through node:zlib.
        const codec = zlib as typeof zlib & {
          zstdDecompressSync: (b: Buffer, opts: { maxOutputLength: number }) => Buffer
        }
        raw = codec.zstdDecompressSync(payload, { maxOutputLength: Math.max(1, wanted.get(hash)!) })
      } catch {
        check(false, 'Invalid compressed payload', 422)
      }
    }
    check(
      raw.length === wanted.get(hash) && fingerprint(raw) === hash,
      'Invalid content digest',
      422,
    )
    parts.set(hash, raw)
    const sealed = await seal(raw, 'content:' + hash, !binary.has(hash))
    blobs.set(hash, Prisma.sql`(${hash},${raw.length},${sealed})`)
  }
  return prisma.$transaction(
    async (tx) => {
      // Use the same reference/expiry lock as live captures.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(721460903)`
      const needed = [...wanted.keys()].filter((h) => !parts.has(h))
      if (needed.length) {
        const stored = await tx.$queryRaw<
          Stored[]
        >`SELECT b.hash,b.payload FROM backups.content b WHERE hash=ANY(${needed}::text[])
          AND EXISTS (SELECT FROM backups.result r WHERE r.hash=b.hash AND (r.category='apic')=${files[0].kind === 'apic'})`
        for (const row of stored) parts.set(row.hash, await unpack(row))
      }
      // Ignore acknowledged files even after deletion. Never recreate orphaned payloads.
      const keys = files.map((f) => sourceKey(source, f.path, f.digest))
      check(new Set(keys).size === keys.length, 'Duplicate file in batch')
      const receipts = await tx.$queryRaw<
        { source_key: string }[]
      >`SELECT source_key FROM backups.import_receipt WHERE source_key=ANY(${keys}::text[])`
      const pending = files.filter((_, i) => !receipts.some((r) => r.source_key === keys[i]))
      const used = new Set(pending.flatMap((f) => f.sections.map((s) => s.hash)))
      const values = [...used].flatMap((hash) => blobs.get(hash) ?? [])
      const added: { size: number; stored: number }[] = []
      for (let i = 0; i < values.length; i += 2000)
        added.push(
          ...(await tx.$queryRaw<
            { size: number; stored: number }[]
          >`INSERT INTO backups.content(hash,size,payload)
 VALUES ${Prisma.join(values.slice(i, i + 2000))} ON CONFLICT DO NOTHING RETURNING size,octet_length(payload) stored`),
        )
      const created: string[] = []
      for (const f of pending) {
        const device = await saveFile(tx, job, source, f, parts)
        if (device) created.push(device)
      }
      await linkNewArchives(tx, created)
      return {
        imported: pending.length,
        stored: added.reduce((v, b) => v + b.stored, 0),
        unique: added.reduce((v, b) => v + b.size, 0),
      }
    },
    { maxWait: 60000, timeout: 90000 },
  )
}
