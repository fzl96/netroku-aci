import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import ipaddr from 'ipaddr.js'
import type { McpToken } from '@prisma/client'

export function issue() {
  return 'nr_' + randomBytes(32).toString('base64url')
}
export function digest(secret: string) {
  return createHash('sha256').update(secret).digest('hex')
}
export function live(token: Pick<McpToken, 'expiresAt' | 'revokedAt'>) {
  return !token.revokedAt && (!token.expiresAt || token.expiresAt.getTime() > Date.now())
}
export function validNetwork(value: string) {
  return ipaddr.isValid(value) || ipaddr.isValidCIDR(value)
}
export function allows(networks: string[], ip: string | null) {
  if (!networks.length) return true
  if (!ip || !ipaddr.isValid(ip)) return false
  const addr = ipaddr.process(ip)
  return networks.some((net) => {
    const [range, bits] = net.includes('/')
      ? ipaddr.parseCIDR(net)
      : ([ipaddr.process(net), ipaddr.process(net).kind() === 'ipv4' ? 32 : 128] as const)
    return addr.kind() === range.kind() && addr.match(range, bits)
  })
}
// Only a proxy holding a separate shared key can attest the connecting IP.
export function clientIP(headers: Headers) {
  const key = process.env.MCP_PROXY_SECRET
  const ip = headers.get('x-netroku-ip')
  if (!key || !ip || !ipaddr.isValid(ip)) return null
  return timingSafeEqual(
    Buffer.from(digest(key)),
    Buffer.from(digest(headers.get('x-netroku-proxy') ?? '')),
  )
    ? ip
    : null
}
type Bucket = { times: number[]; running: number }
const buckets = new Map<string, Bucket>()
export function acquire(t: Pick<McpToken, 'id' | 'rpm' | 'concurrency'>, now = Date.now()) {
  for (const [id, b] of buckets)
    if (!b.running && b.times[b.times.length - 1] <= now - 60000) buckets.delete(id)
  const b = buckets.get(t.id) ?? { times: [], running: 0 }
  b.times = b.times.filter((time) => time > now - 60000)
  if (b.times.length >= t.rpm || b.running >= t.concurrency) return null
  b.times.push(now)
  b.running++
  buckets.set(t.id, b)
  return () => {
    b.running--
  }
}
