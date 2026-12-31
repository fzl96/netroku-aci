import { Prisma } from '@prisma/client'
import type { Input, Tool } from './catalog'
const { sql, raw, join } = Prisma
type Rule = NonNullable<NonNullable<Input['filters']>['and']>[number]
const key = raw("regexp_replace(lower(mac),'[^a-f0-9]','','g')")
function condition(r: Rule) {
  // Identifiers come exclusively from the closed schema.
  let column = raw('"' + r.field + '"')
  if (r.operator === 'gte' || r.operator === 'lte')
    return sql`${column} ${raw(r.operator === 'gte' ? '>=' : '<=')} ${new Date(r.value)}`
  let value = String(r.value).toLowerCase()
  if (r.field === 'mac') {
    column = key
    value = value.replace(/[:.\-]/g, '')
    if (!/^[0-9a-f]+$/.test(value)) return raw('FALSE')
  }
  if (r.field === 'vlan') {
    column = raw("regexp_replace(lower(vlan),'^vlan-','')")
    value = value.replace(/^vlan-/, '')
  }
  return r.operator === 'contains'
    ? sql`strpos(lower(${column}),${value})>0`
    : sql`lower(${column}) ${raw(r.operator === 'eq' ? '=' : 'IS DISTINCT FROM')} ${value}`
}
function predicate(a: Input) {
  const and = a.filters?.and ?? [],
    or = a.filters?.or ?? []
  const clauses = and.map(condition)
  if (or.length) clauses.push(sql`(${join(or.map(condition), ' OR ')})`)
  if (a.epgId) clauses.push(sql`"epgId"=${a.epgId}`)
  if (a.id) clauses.push(sql`id=${a.id}`)
  if (a.mac) clauses.push(condition({ field: 'mac', operator: 'eq', value: a.mac }))
  if (a.vlan) clauses.push(condition({ field: 'vlan', operator: 'eq', value: a.vlan }))
  if (a.interface)
    clauses.push(condition({ field: 'interface', operator: 'eq', value: a.interface }))
  if (a.query) {
    const q = a.query.toLowerCase(),
      mac = q.replace(/[:.\-]/g, '')
    clauses.push(
      sql`(strpos(lower(concat_ws(chr(31),mac,ip,vlan,node,interface,epg,dn,device,"vlanName","learningType")),${q})>0 ${/^[a-f0-9]+$/.test(mac) ? sql`OR strpos(${key},${mac})>0` : Prisma.empty})`,
    )
  }
  return clauses.length ? join(clauses, ' AND ') : raw('true')
}
export function buildQuery(tool: Tool, a: Input, limit: number) {
  const history = tool === 'get_endpoint_history',
    stats = tool === 'get_endpoint_stats'
  const explicit = [...(a.filters?.and ?? []), ...(a.filters?.or ?? [])].some(
    (r) => r.field === 'status',
  )
  const requestedMode =
    history || a.id ? 'all' : (a.status ?? (explicit ? 'all' : stats ? 'active' : 'auto'))
  const mode = a.epgId && requestedMode === 'auto' ? 'active' : requestedMode
  const group =
    a.groupBy === 'vlan'
      ? raw("regexp_replace(lower(vlan),'^vlan-','')")
      : a.groupBy
        ? raw('"' + a.groupBy + '"')
        : raw("'all'::text")
  const count = a.countBy === 'placements' ? raw('count(*)') : sql`count(distinct ${key})`
  const order = stats
    ? raw('count DESC, label')
    : history
      ? raw('"firstSeenAt",id')
      : raw('"lastSeenAt" DESC,source,id')
  return sql`
 WITH sources AS (
 SELECT 'aci' AS source,h.id AS sid,h.name AS device,h."lastEndpointSyncAt" AS synced,s.enabled,s."intervalMinutes" AS minutes
 FROM apic_host h LEFT JOIN resync_schedule s ON s."apicHostId"=h.id
 UNION ALL SELECT 'legacy',d.id,d.hostname,d."lastEndpointSyncAt",s.enabled,s."intervalMinutes"
 FROM legacy_device d LEFT JOIN legacy_collection_settings s ON s.id=1
 ), selected AS (SELECT *,CASE WHEN enabled IS NOT TRUE OR synced IS NULL THEN 'unknown'
 WHEN synced < (now() AT TIME ZONE 'UTC') - minutes * interval '2 minutes' THEN 'stale' ELSE 'fresh' END AS freshness
 FROM sources WHERE ${a.source && a.source !== 'all' ? sql`source=${a.source}` : raw('true')}
 ${a.epgId ? sql`AND source='aci' AND sid=(SELECT "apicHostId" FROM epg_snapshot WHERE id=${a.epgId})` : Prisma.empty}),
 records AS (
 SELECT 'aci' AS source,"apicHostId" AS sid,id,mac,ip,vlan,node,interface,"epgDescr" AS epg,"epgId",dn,null::text AS "vlanName",null::text AS "learningType","isActive","firstSeenAt","lastSeenAt","clearedAt" FROM endpoint
 UNION ALL SELECT 'legacy',"deviceId",id,mac,ip,vlan,null,interface,null,null,null,"vlanName","learningType","isActive","firstSeenAt","lastSeenAt","clearedAt" FROM legacy_endpoint
 ), candidates AS (SELECT *,CASE WHEN "isActive" THEN 'active' ELSE 'historical' END AS status FROM records JOIN selected USING(source,sid)),
 matches AS (SELECT * FROM candidates WHERE ${predicate(a)}),
 hits AS (SELECT * FROM matches WHERE ${mode === 'all' ? raw('true') : mode === 'auto' ? raw('"isActive" OR NOT EXISTS (SELECT 1 FROM matches WHERE "isActive")') : sql`status=${mode}`}),
 results AS (${
   stats
     ? sql`SELECT ${group} AS label,${count}::int AS count,count(distinct ${key})::int AS "uniqueMacs",count(*)::int AS placements FROM hits ${a.groupBy ? raw('GROUP BY 1') : Prisma.empty}`
     : raw(
         'SELECT id,source,sid,device,mac,ip,vlan,node,interface,epg,status,"firstSeenAt","lastSeenAt","clearedAt" FROM hits',
       )
 }),
 page AS (SELECT * FROM results ORDER BY ${order} LIMIT ${limit} OFFSET ${a.offset ?? 0}),
 relevant AS (SELECT * FROM selected s ${
   a.epgId
     ? Prisma.empty
     : sql`WHERE EXISTS (
 SELECT 1 FROM ${stats ? raw('hits') : raw('page')} h WHERE h.source=s.source AND h.sid=s.sid
 )`
 })
 SELECT (SELECT count(*)::int FROM results) AS total,
 (SELECT jsonb_agg(page) FROM page) AS rows,
 (SELECT jsonb_agg(jsonb_build_object('source',source,'device',device,'lastSync',synced,'freshness',freshness)) FROM relevant) AS sync,
 (SELECT count(*)::int FROM selected WHERE freshness <> 'fresh') AS "uncertainSources",
 ${mode === 'auto' ? raw('EXISTS(SELECT 1 FROM hits WHERE NOT "isActive")') : raw('false')} AS fallback`
}
