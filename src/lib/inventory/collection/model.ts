import { z } from 'zod'
export const services = ['legacy', 'backup', 'diagnostics'] as const
export type Service = (typeof services)[number]
export const titles = { legacy: 'Legacy', backup: 'Backups', diagnostics: 'Diagnostics' }
const service = z.enum(services)
const id = z.string().trim().min(1).max(180)
const name = z.string().trim().min(1).max(100)
const optional = id.nullable()
export const criteria = z
  .object({
    site: id.optional(),
    classification: id.optional(),
    kind: id.optional(),
    platform: id.optional(),
    status: id.optional(),
    zone: id.optional(),
  })
  .strict()
export type Criteria = z.infer<typeof criteria>
const target = { managed: optional, fleet: optional }
const identity = { id: optional, name }
const profile = z.object({
  ...identity,
  action: z.literal('credential'),
  kind: z.enum(['password', 'key', 'api']),
  username: z.string().trim().min(1).max(128),
  secret: z.string().min(1).max(32000),
  enable: z.string().max(1024).default(''),
})
export const command = z.discriminatedUnion('action', [
  profile,
  z.object({
    action: z.literal('importMany'),
    ids: z.array(id).min(1).max(500),
    service: z.enum(['legacy', 'backup']),
  }),
  z.object({ action: z.literal('import'), managed: id, service: z.enum(['legacy', 'backup']) }),
  z.object({
    action: z.literal('preference'),
    managed: id,
    service: z.enum(['default', ...services]),
    credential: optional,
  }),
  z.object({ action: z.literal('zone'), name }),
  z.object({ action: z.literal('move'), managed: id, zone: id, ip: z.ipv4().or(z.ipv6()) }),
  z.object({
    action: z.literal('worker'),
    ...identity,
    zones: z.array(id).min(1),
    enabled: z.boolean(),
  }),
  z.object({
    action: z.literal('fleet'),
    ...identity,
    members: z.array(id).max(10000),
    criteria: criteria.nullable(),
  }),
  z.object({
    action: z.literal('policy'),
    ...identity,
    ...target,
    service,
    priority: z.int().min(0).max(10000),
    during_maintenance: z.boolean().default(false),
    enabled: z.boolean(),
    credential: optional,
    driver: z.enum(['cisco_ios', 'cisco_xe', 'cisco_nxos']).nullable(),
    mode: z.enum(['monitor', 'endpoint', 'all']).nullable(),
    profile: optional,
    hours: z.int().refine((h) => [1, 2, 3, 4, 6, 8, 12, 24].includes(h)),
    minute: z.int().min(0).max(1439),
    timezone: name.refine((t) => {
      try {
        if (!/^(UTC|[A-Za-z_]+(?:\/[a-zA-Z_0-9+-]+)+)$/.test(t)) return false
        new Intl.DateTimeFormat('en', { timeZone: t })
        return true
      } catch {
        return false
      }
    }),
  }),
  z.object({ action: z.literal('auto'), id, enabled: z.boolean() }),
  z.object({
    action: z.literal('maintenance'),
    ...target,
    services: z.array(service).min(1),
    starts: z.iso.datetime(),
    ends: z.iso.datetime(),
  }),
  z.object({
    action: z.literal('remove'),
    entity: z.enum(['maintenance', 'policy', 'credential', 'fleet', 'worker']),
    id,
  }),
  z.object({ action: z.literal('enroll'), service, ids: z.array(id).min(1).max(2000) }),
  z.object({ action: z.literal('release'), service, managed: id }),
  z.object({ action: z.literal('pause'), service, managed: id, paused: z.boolean() }),
])
export type Change = z.infer<typeof command>
export type Credential = {
  id: string
  name: string
  kind: 'password' | 'key' | 'api'
  elevated: boolean
  restricted: string | null
  revision: number
}
export type Fleet = { id: string; name: string; members: string[]; criteria: Criteria | null }
export type Worker = { id: string; name: string; enabled: boolean; zones: string[] }
export type Policy = Omit<Extract<Change, { action: 'policy' }>, 'action' | 'id'> & {
  id: string
  automatic: boolean
  schedule: string | null
}
export type Window = Omit<Extract<Change, { action: 'maintenance' }>, 'action'> & { id: string }
export type Preference = Omit<Extract<Change, { action: 'preference' }>, 'action'>
export type Device = {
  id: string
  name: string
  ip: string | null
  site: string | null
  zone: string
  status: string
  platform: string | null
  kinds: string[]
  asset: string | null
  stack: string | null
  serial: string | null
}
export type Binding = {
  managed: string
  service: Service
  ref: string
  signature: string
  paused: boolean
}
export type Source = {
  kind: 'LEGACY' | 'BACKUP'
  ref: string
  managed: string | null
  name: string
  ip: string | null
  site: string
  configured: boolean
  platform: string
  active: boolean
}
export type State = {
  devices: Device[]
  sites: { id: string; name: string; classification: string }[]
  zones: { id: string; name: string }[]
  credentials: Credential[]
  workers: Worker[]
  fleets: Fleet[]
  policies: Policy[]
  windows: Window[]
  preferences: Preference[]
  bindings: Binding[]
  sources: Source[]
  profiles: { id: string; name: string; platform: string }[]
  interval: number
  scheduled: boolean
}
