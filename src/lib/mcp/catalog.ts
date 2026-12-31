import { z } from 'zod'
import { objectDescriptions, objectSchemas, page, text } from './objects'

export const descriptions = {
  search_endpoints:
    'Find ACI and legacy placements. Use eq for complete IP or MAC, query for partial text. Clarify ambiguous results before identifying one endpoint. Active means present at last sync.',
  get_endpoint_details: 'Retrieve a placement by source and record id from a previous search.',
  get_endpoint_history:
    'Chronological observations for one MAC. Movement between observations is inferred, never proof of a live change.',
  get_endpoint_stats:
    'Count unique MACs and placements, optionally grouped. Counts cover the full filter, independent of pagination.',
  list_interface_endpoints:
    'List endpoints on an exact interface. Use a device or node filter to narrow the location.',
  list_vlan_endpoints: 'List placements on an exact VLAN across one or both sources.',
  ...objectDescriptions,
}
export type Tool = keyof typeof descriptions
export const tools = Object.keys(descriptions) as Tool[]
export const toolName = z.enum(tools)
const vlan = z.union([z.number().int().min(1).max(4094), text])
const rule = z.discriminatedUnion('field', [
  z.strictObject({
    field: z.enum([
      'mac',
      'ip',
      'device',
      'node',
      'interface',
      'epg',
      'dn',
      'vlanName',
      'learningType',
    ]),
    operator: z.enum(['eq', 'neq', 'contains']),
    value: text,
  }),
  z.strictObject({
    field: z.literal('vlan'),
    operator: z.enum(['eq', 'neq', 'contains']),
    value: vlan,
  }),
  z.strictObject({
    field: z.enum(['firstSeenAt', 'lastSeenAt', 'clearedAt']),
    operator: z.enum(['gte', 'lte']),
    value: z.iso.datetime({ offset: true }),
  }),
  z.strictObject({
    field: z.literal('status'),
    operator: z.enum(['eq', 'neq']),
    value: z.enum(['active', 'historical']),
  }),
])
const source = z.enum(['aci', 'legacy'])
const base = {
  ...page,
  source: z.enum(['aci', 'legacy', 'all']).optional(),
  query: text.optional(),
  status: z
    .enum(['active', 'historical', 'all', 'auto'])
    .optional()
    .describe(
      'auto prefers active and falls back to historical unless epgId is supplied. Statistics default to active.',
    ),
  filters: z
    .strictObject({ and: z.array(rule).max(12).optional(), or: z.array(rule).max(12).optional() })
    .optional()
    .describe('All AND conditions and at least one supplied OR condition'),
}
const exactEpg = {
  epgId: text
    .optional()
    .describe('Exact ACI EPG record ID. Defaults to active only, request history explicitly.'),
}
export const schemas = {
  ...objectSchemas,
  search_endpoints: z.strictObject({ ...base, ...exactEpg }),
  get_endpoint_details: z.strictObject({ source, id: text }),
  get_endpoint_history: z.strictObject({
    ...page,
    source: base.source,
    mac: text.regex(/^(?:[\da-f]{2}[:-]?){5}[\da-f]{2}$|^[\da-f]{4}\.[\da-f]{4}\.[\da-f]{4}$/i),
  }),
  get_endpoint_stats: z.strictObject({
    ...base,
    ...exactEpg,
    groupBy: z.enum(['source', 'device', 'node', 'interface', 'epg', 'vlan', 'status']).optional(),
    countBy: z.enum(['uniqueMacs', 'placements']).optional(),
  }),
  list_interface_endpoints: z.strictObject({ ...base, interface: text }),
  list_vlan_endpoints: z.strictObject({ ...base, vlan }),
}
export type Input = Partial<
  z.infer<typeof schemas.search_endpoints> &
    Pick<z.infer<typeof schemas.get_endpoint_stats>, 'groupBy' | 'countBy'> & {
      id: string
      mac: string
      interface: string
      vlan: string | number
    }
>
export const limits = {
  rpm: z.number().int().min(1).max(10000),
  concurrency: z.number().int().min(1).max(100),
}
export const configSchema = z
  .strictObject({
    ...limits,
    enabled: z.boolean(),
    retention: z.number().int().min(1).max(3650),
    pageSize: z.number().int().min(1).max(50),
    maxPage: z.number().int().min(1).max(50),
    timeout: z.number().int().min(1).max(60),
  })
  .refine((v) => v.pageSize <= v.maxPage)
export const tokenSchema = z.strictObject({
  ...limits,
  name: text.max(80),
  tools: z.array(toolName).min(1).max(tools.length),
  networks: z.array(text).max(64),
  links: z.boolean(),
  expiresAt: z.iso.datetime().nullable(),
})
