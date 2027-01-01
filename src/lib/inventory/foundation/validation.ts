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
  name: required,
  kind: z.enum(['Standalone', 'Stack']),
  ip: z.union([z.ipv4(), z.ipv6(), z.null()]),
  site: optional,
  platform: optional,
  status: z.enum(operational),
  members: z.array(z.object({ asset: required, member: z.int().min(1).max(32) })).max(32),
})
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
  change: z.union([
    z.object({ entity: z.literal('adopt'), token: required }),
    bulk,
    record,
    z.object({ entity: z.literal('import'), rows: z.array(record).min(1).max(2000) }),
  ]),
})
