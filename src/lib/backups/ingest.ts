import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { legacyConfigPayloadSchema } from '@/lib/schemas/legacy-ingest'
import {
  category,
  check,
  fingerprint,
  normalize,
  open,
  registration,
  seal,
  type Run,
  type Target,
  type Tx,
} from './storage'

export const batchSize = 1024 * 1024
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const finish = z.strictObject({ schema: z.literal(1), parts: z.int().min(1).max(128), digest })
const capture = z.strictObject({
  collected: z.iso.datetime(),
  unreachable: z.boolean(),
  serial: z.string().max(128).nullable(),
  digest: digest.nullable(),
  results: z
    .array(
      z.strictObject({
        status: z.enum(['success', 'failed', 'unsupported', 'timeout', 'skipped']),
        output: z.string(),
      }),
    )
    .max(200),
})
type Capture = z.infer<typeof capture>

export async function register(run: string, bytes: Buffer) {
  const input = registration.parse(JSON.parse(bytes.toString()))
  check(
    !input.profile.startsWith('archive-') &&
      !input.devices.some((d) => d.id.startsWith('archive-')),
    'Invalid live profile',
  )
  const hash = fingerprint(JSON.stringify(input))
  check(new Set(input.devices.map((d) => d.id)).size === input.devices.length)
  return prisma.$transaction(async (tx) => {
    const created =
      await tx.$executeRaw`INSERT INTO backups.run(id,schedule,profile,started,expected,fingerprint)
 VALUES(${run},${input.schedule},${input.profile},${new Date(input.started)},${JSON.stringify(input.devices)}::jsonb,${hash})
 ON CONFLICT DO NOTHING`
    if (!created) {
      const [old] = await tx.$queryRaw<
        { fingerprint: string }[]
      >`SELECT fingerprint FROM backups.run WHERE id=${run}`
      check(old.fingerprint === hash, 'Run identity conflict', 409)
    } else {
      const [p] = await tx.$queryRaw<
        { platform: string }[]
      >`SELECT platform FROM backups.profile WHERE id=${input.profile}`
      const [{ count }] = await tx.$queryRaw<
        { count: number }[]
      >`SELECT count(*)::int FROM backups.device WHERE id=ANY(${input.devices.map((d) => d.id)}::text[]) AND platform=${p.platform}`
      check(count === input.devices.length, 'Unknown device or incompatible profile', 409)
      await tx.$executeRaw`UPDATE backups.schedule SET manual=null WHERE id=${input.schedule} AND manual=${run}`
    }
    return created ? 201 : 200
  })
}

async function lockDevice(tx: Tx, run: string, device: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${run + ':' + device},0))`
  const [info] = await tx.$queryRaw<
    Run[]
  >`SELECT r.*,p.commands,p.platform,p.exclusions FROM backups.run r JOIN backups.profile p ON p.id=r.profile WHERE r.id=${run}`
  const target = info?.expected.find((d) => d.id === device)
  check(target && target.platform === info.platform, 'Unknown target', 404)
  return { info, target }
}

export async function batch(run: string, device: string, index: number, bytes: Buffer) {
  check(
    Number.isInteger(index) &&
      index >= 0 &&
      index < 128 &&
      bytes.length > 0 &&
      bytes.length <= batchSize,
  )
  const hash = fingerprint(bytes)
  const encrypted = await seal(bytes, `upload:${run}:${device}:${index}`, false)
  return prisma.$transaction(async (tx) => {
    const { info } = await lockDevice(tx, run, device)
    const receipts = await tx.$queryRaw<
      { part: number; hash: string }[]
    >`SELECT part,hash FROM backups.receipt WHERE run=${run} AND device=${device} AND part IN (-1,${index})`
    const old = receipts.find((r) => r.part === index)
    if (old) {
      check(old.hash === hash, 'Batch conflict', 409)
      return 200
    }
    check(!receipts.length && info.status === 'running', 'Capture already closed', 409)
    await tx.$executeRaw`INSERT INTO backups.receipt(run,device,part,hash,payload) VALUES(${run},${device},${index},${hash},${encrypted})`
    return 201
  })
}

export function assemble(frame: string[], parts: Buffer[]) {
  check(frame.length === parts.length + 1, 'Invalid framing', 409)
  return Buffer.concat([
    ...parts.flatMap((b, i) => [Buffer.from(frame[i]), b]),
    Buffer.from(frame.at(-1)!),
  ])
}

async function prepare(info: Run, target: Target, payload: Capture) {
  const apic = target.platform === 'apic'
  const { results } = payload
  check(
    results.length === (payload.unreachable ? 0 : info.commands.length),
    'Missing command results',
    409,
  )
  const parts = await Promise.all(
    results.map(async (item, i) => {
      const command = info.commands[i]
      const kind = category(command)
      check((kind === 'apic') === apic)
      const raw = Buffer.from(item.output, apic ? 'base64' : 'utf8')
      let status = item.status
      if (
        status === 'success' &&
        (apic
          ? !raw.length
          : !item.output.trim() ||
            /\[NETROKU (?:COMMAND ERROR|WARNING)\]|--\s*More\s*--/i.test(item.output))
      )
        status = 'failed'
      if (
        status === 'success' &&
        kind === 'configuration' &&
        !legacyConfigPayloadSchema.shape.configuration.safeParse({
          platform: target.platform,
          raw_config: item.output,
        }).success
      )
        status = 'failed'
      const hash = fingerprint(raw)
      const normalized =
        kind === 'configuration' && status === 'success'
          ? fingerprint(normalize(item.output, info.exclusions))
          : null
      return {
        command,
        kind,
        raw,
        status,
        normalized,
        hash,
        encrypted: await seal(raw, 'content:' + hash, !apic),
      }
    }),
  )
  const successes = parts.filter((p) => p.status === 'success')
  const status = payload.unreachable
    ? 'unreachable'
    : !successes.length
      ? 'failed'
      : parts.some((p) => !['success', 'unsupported'].includes(p.status))
        ? 'partial'
        : 'success'
  const frame = apic
    ? ['', '']
    : [
        ...parts.map(
          (p, i) => (i ? '\n\n' : `host: ${target.ip}\n\n`) + `### Command: ${p.command}\n`,
        ),
        '\n',
      ]
  if (!payload.unreachable)
    check(
      fingerprint(
        assemble(
          frame,
          parts.map((p) => p.raw),
        ),
      ) === payload.digest,
      'Original digest mismatch',
      409,
    )
  return { parts, status, frame }
}

async function save(tx: Tx, info: Run, target: Target, payload: Capture) {
  const collected = new Date(payload.collected)
  check(collected.getTime() <= Date.now() + 300000, 'Invalid capture time')
  const { parts, status, frame } = await prepare(info, target, payload)
  const id = randomUUID()
  const framing = payload.unreachable
    ? null
    : await seal(Buffer.from(JSON.stringify(frame)), 'frame:' + id)
  const sync = parts.some((p) => p.command === 'show run' && p.status === 'success')
    ? 'pending'
    : null
  const owner = target.asset ?? target.stack
  // Serialize reference creation and garbage collection, not network uploads.
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(721460903)`
  await tx.$queryRaw`SELECT 1 FROM backups.ensure_month(${collected}::timestamptz)`
  await tx.$executeRaw`INSERT INTO backups.capture(id,run,device,name,site,platform,collected,status,digest,framing,sync,serial,owner)
 VALUES(${id},${info.id},${target.id},${target.name},${target.site},${target.platform},${collected},${status},${payload.digest},${framing},${sync},${payload.serial},${owner})`
  for (const [ordinal, p] of parts.entries()) {
    await tx.$executeRaw`INSERT INTO backups.content VALUES(${p.hash},${p.raw.length},${p.encrypted}) ON CONFLICT DO NOTHING`
    if (p.normalized)
      await tx.$executeRaw`INSERT INTO backups.document VALUES(${p.hash},${p.raw.toString().replaceAll('\0', '')}) ON CONFLICT DO NOTHING`
    await tx.$executeRaw`INSERT INTO backups.result(capture,collected,device,ordinal,command,category,status,hash,normalized,expires)
 SELECT ${id},${collected},${target.id},${ordinal},${p.command},category,${p.status},${p.hash},${p.normalized},${collected}::timestamptz+days*interval '1 day'
 FROM backups.retention WHERE category=${p.kind}`
  }
}

export async function complete(run: string, device: string, body: unknown) {
  const input = finish.parse(body)
  return prisma.$transaction(
    async (tx) => {
      const { info, target } = await lockDevice(tx, run, device)
      const rows = await tx.$queryRaw<
        { part: number; hash: string; payload: Uint8Array }[]
      >`SELECT part,hash,payload FROM backups.receipt WHERE run=${run} AND device=${device} ORDER BY part`
      if (rows[0]?.part === -1) {
        check(
          rows[0].hash === input.digest && rows.length === input.parts + 1,
          'Completion conflict',
          409,
        )
        return 200
      }
      check(
        rows.length === input.parts && rows.every((r, i) => r.part === i),
        'Missing batches. Resend all parts.',
        409,
      )
      const plain = await Promise.all(
        rows.map((r) => open(r.payload, `upload:${run}:${device}:${r.part}`)),
      )
      const bytes = Buffer.concat(plain)
      check(fingerprint(bytes) === input.digest, 'Upload digest mismatch', 409)
      await save(tx, info, target, capture.parse(JSON.parse(bytes.toString())))
      await tx.$executeRaw`UPDATE backups.receipt SET payload=null WHERE run=${run} AND device=${device}`
      await tx.$executeRaw`INSERT INTO backups.receipt(run,device,part,hash) VALUES(${run},${device},-1,${input.digest})`
      return 201
    },
    { timeout: 60000, maxWait: 15000 },
  )
}

export async function closeRun(run: string) {
  return prisma.$transaction(async (tx) => {
    const [r] = await tx.$queryRaw<
      Run[]
    >`SELECT status,expected FROM backups.run WHERE id=${run} FOR UPDATE`
    check(r, 'Unknown run', 404)
    if (r.status !== 'running') return 200
    const rows = await tx.$queryRaw<
      { status: string }[]
    >`SELECT status FROM backups.capture WHERE run=${run}`
    check(rows.length === r.expected.length, 'Incomplete device list', 409)
    const status = rows.every((r) => r.status === 'success')
      ? 'success'
      : rows.some((r) => ['success', 'partial'].includes(r.status))
        ? 'partial'
        : 'failed'
    await tx.$executeRaw`UPDATE backups.run SET status=${status},finished=now() WHERE id=${run}`
    return 201
  })
}
