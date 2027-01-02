import { z } from 'zod'
import { kinds, lifecycle, operational } from './fields'

const text = z.string().trim().max(128)
const required = text.min(1)
const optional = text.nullish().transform((v) => v || null)
const key = { id: required.optional(), updated: text.optional() }
export const asset = z.object({
  ...key,
  entity: z.literal('assets'),
  name: optional,
  kind: z.enum([...kinds, 'Unclassified']),
  vendor: required,
  model: optional,
  serial: optional,
  tag: optional,
  status: z.enum(lifecycle),
  height: z.coerce.number().int().min(1).max(60),
  site: optional,
  location: optional,
  rack: optional,
  position: z.int().positive().nullable().optional(),
  notes: z.string().trim().max(2000).nullish(),
})
const site = z.object({
  ...key,
  entity: z.literal('sites'),
  name: required,
  classification: required,
  code: optional,
  region: optional,
  city: optional,
  address: z.string().trim().max(256).nullish(),
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
})
const model = z.object({
  ...key,
  entity: z.literal('catalog'),
  vendor: required,
  model: required,
  aliases: z.array(required).max(50),
  height: z.coerce.number().int().min(1).max(60),
  family: optional,
  stackable: z.boolean(),
  kind: z.enum(kinds),
})
export const managed = z.object({
  ...key,
  entity: z.literal('managed'),
  zone: required.optional(),
  name: required,
  kind: z.enum(['Standalone', 'Stack']),
  ip: z.union([z.ipv4(), z.ipv6(), z.null()]),
  site: optional,
  platform: optional,
  status: z.enum(operational),
  members: z.array(z.object({ asset: required, member: z.int().min(1).max(32) })).max(32),
})

// Only an explicit existing-asset reference may carry an ID during registration.
const newAsset = asset.omit({ entity: true, id: true, updated: true }).strict()
const identity = managed
  .pick({ zone: true, name: true, ip: true, platform: true, status: true })
  .strict()
const hardware = z.union([required, newAsset])
export const registration = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('operational'),
    device: identity,
    hardware,
  }),
  z.strictObject({
    mode: z.literal('spare'),
    hardware: newAsset.omit({ status: true }),
  }),
  z.strictObject({
    mode: z.literal('unidentified'),
    device: identity.extend({ site: optional, kind: managed.shape.kind }),
  }),
  z.strictObject({
    mode: z.literal('stack'),
    device: identity,
    members: z
      .array(z.strictObject({ member: z.int().min(1).max(32), hardware }))
      .min(2)
      .max(32),
  }),
])
export type RegistrationMode = z.infer<typeof registration>['mode']

export const record = z.discriminatedUnion('entity', [
  asset,
  managed,
  site,
  model,
  z.object({ entity: z.literal('type'), name: required }),
])
const bulk = z.object({
  entity: z.literal('move'),
  ids: z.array(required).min(1).max(20000),
  site: required,
  location: optional,
  status: z.enum(lifecycle).optional(),
})
export const command = z.object({
  reason: z.string().trim().max(512).default(''),
  ticket: text.default(''),
  change: z.discriminatedUnion('entity', [
    z.object({ entity: z.literal('adopt'), token: required }),
    bulk,
    ...record.options,
    z.object({ entity: z.literal('register'), input: registration }),
    z.object({ entity: z.literal('import'), rows: z.array(record).min(1).max(2000) }),
  ]),
})
