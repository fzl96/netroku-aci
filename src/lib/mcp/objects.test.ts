import { expect, test } from 'bun:test'
import { z } from 'zod'
import { schemas, tokenSchema, tools } from './catalog'
import { inventoryLog, present } from './presentation'

test('all tools have strict discoverable schemas and can be granted together', () => {
  expect(tools).toHaveLength(13)
  for (const name of tools) {
    expect(z.toJSONSchema(schemas[name], { target: 'draft-7' }).additionalProperties).toBe(false)
    expect(schemas[name].safeParse({ unsafe: true }).success).toBe(false)
  }
  expect(
    tokenSchema.safeParse({
      name: 'all',
      tools,
      links: false,
      networks: [],
      rpm: 60,
      concurrency: 1,
      expiresAt: null,
    }).success,
  ).toBe(true)
})
test('object rules are scoped and subnet containment accepts only IP addresses', () => {
  expect(schemas.search_bds.safeParse({ containsIp: '192.0.2.0/24' }).success).toBe(false)
  expect(schemas.search_bds.safeParse({ containsIp: '2001:db8::1' }).success).toBe(true)
  const rule = { field: 'managementIp', operator: 'eq', value: '192.0.2.3' }
  const filters = { and: [rule] }
  expect(schemas.search_epgs.safeParse({ filters }).success).toBe(false)
  expect(schemas.search_inventory_devices.safeParse({ filters }).success).toBe(true)
  expect(
    schemas.search_inventory_devices.safeParse({ filters: { or: Array(13).fill(rule) } }).success,
  ).toBe(false)
  expect(
    schemas.search_bds.safeParse({
      filters: { and: [{ ...rule, field: 'containsIp', value: 'bad' }] },
    }).success,
  ).toBe(false)
  expect(schemas.list_epg_bindings.safeParse({ vlan: 4095 }).success).toBe(false)
  expect(schemas.list_epg_bindings.safeParse({ vlan: 'vlan-4095' }).success).toBe(false)
  expect(schemas.list_epg_bindings.safeParse({ vlan: 'vlan-10' }).success).toBe(true)
})
test('all inventory identifiers are redacted, including nested filter values', () => {
  const params = inventoryLog({
    id: 'secret',
    query: 'secret',
    leaf: 101,
    filters: {
      and: [{ field: 'assetTag', operator: 'contains', value: 'secret' }],
      or: [{ field: 'managementIp', operator: 'eq', value: 'secret' }],
    },
  })
  expect(JSON.stringify(params)).not.toMatch(/secret|101/)
  expect(JSON.stringify(params)).toContain('assetTag')
})
test('links use only opaque record identity and obey the token flag', () => {
  const result = {
    rows: [{ apicId: 'a', id: 'record' }],
    total: 1,
    uncertainSources: 0,
    sync: null,
    fallback: false,
  }
  const href = present('get_bd_details', result, true, 0).rows[0].link
  expect(String(href)).toEndWith('/bds?apic=a&recordId=record')
  expect(present('get_bd_details', result, false, 0).rows[0]).not.toHaveProperty('link')
})
