import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Prisma } from '@prisma/client'

export class BackupError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}
export function check(ok: unknown, message = 'Invalid request', status = 400): asserts ok {
  if (!ok) throw new BackupError(message, status)
}
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
export const fingerprint = (value: Uint8Array | string) =>
  createHash('sha256').update(value).digest('hex')
function key(version: number) {
  const raw =
    process.env['BACKUP_KEY_' + version] ?? (version === 1 ? process.env.ENCRYPTION_KEY : undefined)
  check(raw && /^[a-f0-9]{64}$/i.test(raw), 'Backup key unavailable', 503)
  return Buffer.from(raw, 'hex')
}
// Version, codec, 96-bit nonce, authentication tag, ciphertext. Bind the envelope to its use.
export async function seal(bytes: Buffer, context: string, compress = true) {
  const version = z.coerce
    .number()
    .int()
    .min(1)
    .max(255)
    .parse(process.env.BACKUP_KEY_VERSION ?? 1)
  const nonce = randomBytes(12)
  const header = Buffer.from([version, Number(compress)])
  const cipher = createCipheriv('aes-256-gcm', key(version), nonce)
  cipher.setAAD(Buffer.concat([header, Buffer.from(context)]))
  const data = Buffer.concat([
    cipher.update(compress ? await Bun.zstdCompress(bytes) : bytes),
    cipher.final(),
  ])
  return Buffer.concat([header, nonce, cipher.getAuthTag(), data])
}
export async function open(payload: Uint8Array, context: string) {
  const bytes = Buffer.from(payload)
  const decipher = createDecipheriv('aes-256-gcm', key(bytes[0]), bytes.subarray(2, 14))
  decipher.setAAD(Buffer.concat([bytes.subarray(0, 2), Buffer.from(context)]))
  decipher.setAuthTag(bytes.subarray(14, 30))
  const raw = Buffer.concat([decipher.update(bytes.subarray(30)), decipher.final()])
  return bytes[1] ? Buffer.from(await Bun.zstdDecompress(raw)) : raw
}
export type Tx = Prisma.TransactionClient
export type Stored = { hash: string; payload: Uint8Array }
export async function unpack(row: Stored) {
  const raw = await open(row.payload, 'content:' + row.hash)
  check(fingerprint(raw) === row.hash, 'Backup integrity check failed', 500)
  return raw
}
export function normalize(body: string, exclusions: string[] = []) {
  return body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter(
      (line) =>
        !/^(?:!\s*(?:Time:|Last configuration change|NVRAM config last updated)|Building configuration|Current configuration\s*:)/i.test(
          line,
        ) && !exclusions.some((prefix) => line.startsWith(prefix)),
    )
    .join('\n')
}

export const categories = [
  'configuration',
  'inventory',
  'network',
  'diagnostics',
  'logs',
  'apic',
] as const
export function category(command: string) {
  if (command === 'snapshot') return 'apic'
  if (['show run', 'show start'].includes(command)) return 'configuration'
  if (/^show (version|inv|hardware|module|license)/.test(command)) return 'inventory'
  if (command === 'show logg') return 'logs'
  if (
    /^show (ip (arp|route|ospf|bgp|eigrp)|mac |vlan|cdp|lldp|span|vpc|standby|hsrp|vrrp)/.test(
      command,
    )
  )
    return 'network'
  return 'diagnostics'
}
export const label = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\x00-\x1f]+$/)
export const platform = z.enum(['iosxe', 'nxos', 'apic'])
export const target = z.object({
  id,
  name: label,
  site: label,
  ip: z.ipv4().or(z.ipv6()),
  platform,
  asset: id.nullable(),
  stack: id.nullable(),
  serial: label.nullable(),
})
export type Target = z.infer<typeof target>
export const registration = z.strictObject({
  schema: z.literal(1),
  schedule: id,
  profile: id,
  started: z.iso.datetime(),
  devices: z.array(target).min(1).max(10000),
})
export type Run = {
  id: string
  profile: string
  expected: Target[]
  commands: string[]
  exclusions: string[]
  platform: string
  status: string
}
export type DevicePlan = Target & { credentials: Uint8Array }
export type Schedule = {
  id: string
  group_name: string
  profile: string
  zone: string
  minute: number
  hours: number
  concurrency: number
  timeout: number
  retries: number
  manual: string | null
  enabled: boolean
}
export type Profile = {
  id: string
  name: string
  version: number
  commands: string[]
  platform: string
  exclusions: string[]
}
export const safeHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
}
export function failure(error: unknown) {
  const known = error instanceof BackupError
  const status = known
    ? error.status
    : error instanceof z.ZodError || error instanceof SyntaxError
      ? 400
      : 500
  return Response.json(
    {
      error: known
        ? error.message
        : status === 400
          ? 'Invalid request'
          : 'Backup service unavailable',
    },
    { status, headers: safeHeaders },
  )
}
export async function bounded(req: Request, max: number) {
  const reader = req.body?.getReader()
  check(reader, 'Missing body')
  let size = 0
  const parts: Uint8Array[] = []
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      throw new BackupError('Upload too large', 413)
    }
    parts.push(value)
  }
  return Buffer.concat(parts)
}
