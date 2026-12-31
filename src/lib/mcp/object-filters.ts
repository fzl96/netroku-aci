import { Prisma } from '@prisma/client'
import type { ObjectInput, Rule } from './objects'

const { sql, join } = Prisma
type Predicate = (rule: Rule) => Prisma.Sql
export type Fields = Record<string, Prisma.Sql | Predicate>
const bindingFields = new Set(['pod', 'leaf', 'port', 'pathType', 'mode', 'vlan'])

export function matches(column: Prisma.Sql, rule: Rule) {
  if ((rule.field === 'id' || rule.field.endsWith('Id')) && rule.operator !== 'contains')
    return sql`${column} = ${String(rule.value)}`
  const value = String(rule.value).toLowerCase()
  return rule.operator === 'contains'
    ? sql`strpos(lower(${column}::text),${value})>0`
    : sql`lower(${column}::text) = ${value}`
}

export function arrayMatch(array: Prisma.Sql): Predicate {
  return (rule) =>
    sql`EXISTS(SELECT 1 FROM unnest(${array}) item WHERE ${matches(sql`item`, rule)})`
}

export const pathFields: Fields = {
  pod: sql`p.pod`,
  leaf: arrayMatch(sql`string_to_array(p.node,'-')`),
  port: sql`CASE WHEN p."pathType"<>'unknown' THEN p.port END`,
  pathType: sql`p."pathType"`,
  mode: sql`p.mode`,
  vlan: (r) =>
    matches(sql`regexp_replace(lower(p.encap),'^vlan-','')`, {
      ...r,
      value: String(r.value).replace(/^vlan-/i, ''),
    }),
}

function condition(fields: Fields, r: Rule) {
  const test = fields[r.field]
  if (!test) throw new Error('Unsupported search field')
  return typeof test === 'function' ? test(r) : matches(test, r)
}
function hasBinding(rules: Rule[]) {
  return sql`EXISTS(SELECT 1 FROM epg_path_binding p WHERE p."epgId"=e.id AND ${join(
    rules.map((r) => condition(pathFields, r)),
    ' AND ',
  )})`
}

export function where(args: ObjectInput, fields: Fields, freeText: Prisma.Sql, parent = false) {
  const clauses: Prisma.Sql[] = []
  const rules = [...(args.filters?.and ?? [])]
  for (const [field, value] of Object.entries(args)) {
    if (Object.hasOwn(fields, field) && (typeof value === 'string' || typeof value === 'number'))
      rules.push({ field, operator: 'eq', value })
  }
  if (args.query)
    clauses.push(matches(freeText, { field: 'query', operator: 'contains', value: args.query }))
  const bindings: Rule[] = []
  function rule(r: Rule) {
    const test =
      parent && bindingFields.has(r.field)
        ? hasBinding(r.operator === 'neq' ? [r] : [...bindings, r])
        : condition(fields, r)
    return r.operator === 'neq' ? sql`(${test}) IS NOT TRUE` : test
  }
  // Positive path constraints must coincide on a single binding. Exclusions
  // reject the entire parent even when another binding satisfies the search.
  for (const r of rules) {
    if (parent && bindingFields.has(r.field) && r.operator !== 'neq') bindings.push(r)
    else clauses.push(rule(r))
  }
  if (bindings.length) clauses.push(hasBinding(bindings))
  if (args.filters?.or?.length) clauses.push(sql`(${join(args.filters.or.map(rule), ' OR ')})`)
  return clauses.length ? join(clauses, ' AND ') : sql`true`
}

export function subnetContains(value: string | number) {
  // A malformed stored gateway must not abort a search across other fabrics.
  return sql`CASE WHEN pg_input_is_valid(subnet->>'ip','inet')
    THEN ${String(value)}::inet <<= (subnet->>'ip')::inet ELSE false END`
}
