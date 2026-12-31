import { Prisma } from '@prisma/client'
import { devices, isLeafLookup, leafResolution } from './devices'
import { bridgeDomains, epgs } from './fabric'
import { objectDescriptions, type ObjectInput, type ObjectTool } from './objects'
import type { Tool, Input } from './catalog'
import { buildQuery } from './query'

const { sql, join, empty } = Prisma

export function queryFor(tool: Tool, input: unknown, limit: number) {
  // Called only with the arguments parsed by the corresponding catalog schema.
  if (!Object.hasOwn(objectDescriptions, tool)) return buildQuery(tool, input as Input, limit)
  return objectQuery(tool as ObjectTool, input as ObjectInput, limit)
}

function objectQuery(tool: ObjectTool, a: ObjectInput, limit: number) {
  const inventory = tool === 'search_inventory_devices' || tool === 'get_inventory_device_details'
  const bd = tool === 'search_bds' || tool === 'get_bd_details'
  const bindings = tool === 'list_epg_bindings'
  const lookup = inventory && isLeafLookup(a)
  const records = inventory
    ? devices(a, !!a.id)
    : bd
      ? bridgeDomains(a, !!a.id)
      : epgs(a, bindings ? 'bindings' : a.id ? 'details' : 'search')
  const order = inventory
    ? sql`name,id`
    : sql`apic,"apicId",tenant,name,${bd || bindings ? sql`id` : sql`"_order"`}`
  const datasets = inventory
    ? [sql`('nodes',h."lastNodeSyncAt")`]
    : [
        sql`('bds',h."lastBdSyncAt")`,
        sql`('epgs',h."lastEpgSyncAt")`,
        ...(!bd && !bindings ? [sql`('endpoints',h."lastEndpointSyncAt")`] : []),
      ]
  const scope = syncScope(a, inventory)
  return sql`WITH records AS NOT MATERIALIZED (${records}),
    page AS (SELECT * FROM records ORDER BY ${order} LIMIT ${limit} OFFSET ${a.offset ?? 0}),
    sync AS (
      SELECT h.id AS "apicId",h.name apic,t.dataset,t.synced AS "lastSync",
        CASE WHEN s.enabled IS NOT TRUE OR t.synced IS NULL THEN 'unknown'
          WHEN t.synced < (now() AT TIME ZONE 'UTC') - s."intervalMinutes"*interval '2 minutes' THEN 'stale'
          ELSE 'fresh' END AS freshness
      FROM apic_host h LEFT JOIN resync_schedule s ON s."apicHostId"=h.id
      CROSS JOIN LATERAL (VALUES ${join(datasets)}) t(dataset,synced)
      WHERE ${scope})
    SELECT (SELECT count(*)::int FROM records) AS total,
      (SELECT jsonb_agg(to_jsonb(page)-'_order' ORDER BY ${order}) FROM page) AS rows,
      (SELECT jsonb_agg(sync ORDER BY "apicId",dataset) FROM sync) AS sync,
      (SELECT count(DISTINCT "apicId")::int FROM sync WHERE freshness<>'fresh') AS "uncertainSources",
      false AS fallback
      ${
        a.peerOf
          ? sql`,(SELECT jsonb_agg(g ORDER BY tenant) FROM (
         SELECT tenant,jsonb_agg(id ORDER BY name,id) AS "epgIds" FROM page GROUP BY tenant
       ) g) AS "peerGroups"`
          : empty
      }
      ${lookup ? sql`,coalesce(${leafResolution(a)},'missing') AS "leafResolution"` : empty}`
}

function syncScope(a: ObjectInput, inventory: boolean) {
  if (a.apicId) return sql`h.id=${String(a.apicId)}`
  if (a.bdId) return sql`h.id=(SELECT "apicHostId" FROM bd_snapshot WHERE id=${String(a.bdId)})`
  if (a.epgId || a.peerOf)
    return sql`h.id=(SELECT "apicHostId" FROM epg_snapshot WHERE id=${String(a.epgId ?? a.peerOf)})`
  if (a.apic) return sql`lower(h.name)=lower(${String(a.apic)})`
  if (inventory || a.id) return sql`h.id IN (SELECT "apicId" FROM page)`
  return sql`true`
}
