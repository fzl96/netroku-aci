import { z } from 'zod'

export const text = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\x00]*$/)
export const page = {
  limit: z.number().int().positive().max(50).optional(),
  offset: z.number().int().min(0).max(10000000).optional(),
}
export const objectDescriptions = {
  search_bds:
    'Find bridge domains across APICs. Use containsIp for IPv4/IPv6 subnet containment. Follow id with search_epgs(bdId).',
  get_bd_details:
    'Get routing, flooding, subnets, L3Outs and known vs resolved EPG counts by BD id.',
  search_epgs:
    'Find EPGs or list members by bdId. Unresolved members have no detail id. For unverified opposite-role contract candidates use peerOf (EPG id) and optionally contract. Names do not establish connectivity. Binding exclusions remove the whole EPG.',
  get_epg_details:
    'Get BD association, domains, policy, contract roles, configured binding and active endpoint counts by EPG id. Follow with list_epg_bindings or search_endpoints using epgId.',
  list_epg_bindings:
    'List configured static bindings by EPG, leaf, port or VLAN. A vPC is one logical binding. Resolve each leaf separately in search_inventory_devices with apicId, pod and leaf.',
  search_inventory_devices:
    'Find registered devices including management IPs, serials and asset tags. Use apicId, pod and leaf together to check the inventory link for a binding.',
  get_inventory_device_details:
    'Get a registered device by id, including management IP, asset identifiers, location, stack and source status.',
}
export type ObjectTool = keyof typeof objectDescriptions

const ip = z.union([z.ipv4(), z.ipv6()])
const numberText = z.union([text, z.number().int().nonnegative().max(2147483647)])
const fabric = { apicId: text, apic: text, tenant: text, name: text }
const binding = {
  pod: numberText,
  leaf: numberText,
  port: text,
  pathType: text,
  mode: text,
  vlan: z.union([
    text.regex(/^(?:vlan-)?[0-9]{1,4}$/i).refine((value) => {
      const id = Number(value.replace(/^vlan-/i, ''))
      return id >= 1 && id <= 4094
    }),
    z.number().int().min(1).max(4094),
  ]),
}
const epg = {
  ...fabric,
  appProfile: text,
  bdId: text,
  bridgeDomain: text,
  contract: text,
  role: z.enum(['provider', 'consumer']),
  ...binding,
}
const bd = {
  ...fabric,
  vrf: text,
  routing: z.enum(['yes', 'no']),
  l3Out: text,
  subnet: text,
  containsIp: ip,
}
const device = {
  name: text,
  serialNumber: text,
  assetTag: text,
  managementIp: text,
  vendor: text,
  model: text,
  version: text,
  status: text,
  site: text,
  rack: text,
  rackPosition: numberText,
  stack: text,
  stackMember: numberText,
  stackRole: text,
  source: z.enum(['aci', 'legacy', 'unlinked']),
  apicId: text,
  apic: text,
  pod: numberText,
  leaf: numberText,
}

function search<T extends Record<string, z.ZodType>>(fields: T) {
  const rule = z
    .strictObject({
      field: z.enum(Object.keys(fields) as [string, ...string[]]),
      operator: z.enum(['eq', 'neq', 'contains']),
      value: numberText,
    })
    .superRefine((r, ctx) => {
      if (
        !fields[r.field].safeParse(r.value).success ||
        (r.field === 'containsIp' && r.operator === 'contains')
      )
        ctx.addIssue({
          code: 'custom',
          path: ['value'],
          message: 'Invalid value or operator for this field',
        })
    })
  const named = z.strictObject(fields).partial()
  return z.strictObject({
    ...page,
    query: text.optional(),
    ...named.shape,
    filters: z
      .strictObject({ and: z.array(rule).max(12).optional(), or: z.array(rule).max(12).optional() })
      .optional()
      .describe('All AND rules and at least one supplied OR rule. neq excludes exact matches.'),
  })
}
const details = z.strictObject({ id: text })
export const objectSchemas = {
  search_bds: search(bd),
  get_bd_details: details,
  search_epgs: search(epg).extend({
    peerOf: text
      .optional()
      .describe('Return unverified contract name matches on the same APIC in the opposite role'),
  }),
  get_epg_details: details,
  list_epg_bindings: search({ ...epg, epgId: text }),
  search_inventory_devices: search(device),
  get_inventory_device_details: details,
}
export type ObjectInput = {
  id?: string
  query?: string
  filters?: { and?: Rule[]; or?: Rule[] }
  limit?: number
  offset?: number
} & Partial<
  Record<
    keyof typeof epg | keyof typeof bd | keyof typeof device | 'peerOf' | 'epgId',
    string | number
  >
>
export type Rule = { field: string; operator: 'eq' | 'neq' | 'contains'; value: string | number }
