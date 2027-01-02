import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import type { Prisma } from '@prisma/client'
import { serialKey } from '../sources/identity'

export type Tx = Prisma.TransactionClient
export type Asset = {
  id: string
  number: string
  name: string
  serial: string | null
  tag: string | null
  vendor: string
  model: string
  kind: string
  status: string
  site: string | null
  location: string | null
  rack: string | null
  position: number | null
  height: number
  notes: string | null
  ip: string | null
  stack: string | null
  member: number | null
  source: string | null
  assignedBefore: boolean
  managed: string | null
  updated: string
}
export type Managed = {
  id: string
  name: string
  kind: 'Standalone' | 'Stack'
  ip: string | null
  site: string | null
  zone: string
  status: string
  platform: string | null
  updated: string
  members: { asset: string; member: number }[]
}
export type Site = {
  id: string
  name: string
  classification: string
  code: string | null
  city: string | null
  region: string | null
  address: string | null
  latitude: number | null
  longitude: number | null
  updated: string
}
export type Model = {
  id: string
  kind: string
  model: string
  vendor: string
  family: string | null
  aliases: string[]
  height: number
  updated: string
  stackable: boolean
}
export type Rack = { id: string; name: string; site: string; height: number }
export type Proposal = {
  name: string
  kind: Managed['kind']
  ip: string | null
  members: Managed['members']
  reason: string
  site: string | null
}
export const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

export async function registry(db: Tx) {
  const [assets, managed, sites, racks, types, catalog, zones] = await Promise.all([
    db.$queryRaw<
      Asset[]
    >`SELECT d.id,'NET-'||lpad(asset_no::text,greatest(8,length(asset_no::text)),'0') AS number,
 d.name,d."serialNumber" AS serial,d."assetTag" AS tag,d.vendor,d.model,d.kind,d.status::text,d.site_id AS site,
 d.location,d."rackId" AS rack,d."rackPosition" AS position,d."heightU" AS height,d.notes,
 d.management_ip AS ip,d.device_stack_id AS stack,d.stack_member AS member,s.kind::text AS source,
 EXISTS(SELECT FROM inventory.assignment h WHERE h.asset=d.id) AS "assignedBefore",
 a.managed,d."updatedAt"::text AS updated FROM device d
 LEFT JOIN inventory_source s ON s."deviceId"=d.id
 LEFT JOIN inventory.assignment a ON a.asset=d.id AND a.ended IS NULL WHERE NOT EXISTS(SELECT FROM inventory.redirect WHERE entity='device' AND old_id=d.id) ORDER BY asset_no`,
    db.$queryRaw<
      Managed[]
    >`SELECT m.id,m.name,m.kind,host(m.ip) ip,m.zone,m.status,m.platform,m.updated::text,
 CASE WHEN count(a.asset)=0 THEN m.site_id ELSE min(d.site_id) END AS site,
 coalesce(jsonb_agg(jsonb_build_object('asset',a.asset,'member',a.member) ORDER BY a.member)
 FILTER (WHERE a.asset IS NOT NULL),'[]') members
 FROM inventory.managed m LEFT JOIN inventory.assignment a ON a.managed=m.id AND a.ended IS NULL
 LEFT JOIN device d ON d.id=a.asset WHERE NOT EXISTS(SELECT FROM inventory.redirect WHERE entity='managed' AND old_id=m.id) GROUP BY m.id ORDER BY m.name,m.id`,
    db.$queryRaw<
      Site[]
    >`SELECT id,name,classification,code,city,region,address,latitude,longitude,"updatedAt"::text AS updated FROM site ORDER BY name,id`,
    db.$queryRaw<Rack[]>`SELECT id,name,"siteId" site,"heightU" height FROM rack ORDER BY name`,
    db.$queryRaw<{ name: string }[]>`SELECT name FROM inventory.site_type ORDER BY name`,
    db.$queryRaw<
      Model[]
    >`SELECT id,kind,model,vendor,family,aliases,height,stackable,updated::text FROM inventory.catalog ORDER BY vendor,model`,
    db.$queryRaw<{ id: string; name: string }[]>`SELECT id,name FROM collection.zone ORDER BY name`,
  ])
  return { assets, managed, sites, racks, types: types.map((x) => x.name), catalog, zones }
}

export type Registry = Awaited<ReturnType<typeof registry>>
export async function readiness(tx: Tx, data: Registry) {
  const stacks = await tx.deviceStack.findMany({
    select: { id: true, name: true, observedHostname: true, observedManagementIp: true },
  })
  const stackById = new Map(stacks.map((s) => [s.id, s]))
  const groups = new Map<string, Asset[]>()
  const serials = new Map<string, number>()
  for (const a of data.assets) {
    const key = a.stack ? 'stack:' + a.stack : 'device:' + a.id
    const list = groups.get(key) ?? []
    list.push(a)
    groups.set(key, list)
    const serial = serialKey(a.serial)
    if (serial) serials.set(serial, (serials.get(serial) ?? 0) + 1)
  }
  const proposals: Proposal[] = []
  const used = new Set(data.managed.filter((m) => m.zone === 'default' && m.ip).map((m) => m.ip))
  const addresses = new Map<string, number>()
  let mapped = 0,
    physicalOnly = 0
  for (const assets of groups.values()) {
    const a = assets[0]
    if (assets.every((v) => v.managed)) {
      mapped++
      continue
    }
    const stack = a.stack ? stackById.get(a.stack) : undefined
    if (assets.every((v) => v.assignedBefore && !v.managed) || (!stack && !a.ip && !a.source)) {
      physicalOnly++
      continue
    }
    const sites = new Set(assets.map((v) => v.site).filter(Boolean))
    const ips = [
      ...new Set(
        [stack?.observedManagementIp, ...assets.map((v) => v.ip)]
          .filter((v): v is string => !!v)
          .map((v) => (isIP(v) ? ipaddr.parse(v).toString() : v)),
      ),
    ]
    const ip = ips.length === 1 ? ips[0] : null
    if (ip) addresses.set(ip, (addresses.get(ip) ?? 0) + 1)
    const members = assets
      .map((v) => ({ asset: v.id, member: stack ? (v.member ?? 0) : 1 }))
      .sort((a, b) => a.member - b.member)
    const reason = assets.some((v) => v.assignedBefore)
      ? 'Partially assigned stack'
      : assets.some((v) => v.status !== 'ACTIVE')
        ? 'Check lifecycle'
        : sites.size > 1
          ? 'Multiple sites'
          : ips.length > 1
            ? 'Multiple addresses'
            : !ip || !isIP(ip)
              ? 'Missing or invalid IP'
              : assets.some((v) => !serialKey(v.serial) || serials.get(serialKey(v.serial)!) !== 1)
                ? 'Verify serial'
                : members.some((v) => v.member < 1 || v.member > 32) ||
                    new Set(members.map((v) => v.member)).size !== members.length
                  ? 'Check member numbers'
                  : ''
    proposals.push({
      name: stack?.observedHostname || stack?.name || a.name,
      kind: stack ? 'Stack' : 'Standalone',
      ip,
      site: [...sites][0] ?? null,
      reason,
      members,
    })
  }
  for (const p of proposals)
    if (p.ip && (used.has(p.ip) || (addresses.get(p.ip) ?? 0) > 1)) p.reason = 'IP conflict'
  const ready = proposals.filter((p) => !p.reason)
  return {
    proposals,
    token: digest([ready, data.assets.map((a) => [a.id, a.updated])]),
    mapped,
    physicalOnly,
    missingSite: data.assets.filter((a) => !a.site).length,
  }
}

export async function history(tx: Tx, entity: string, id: string) {
  const events = await tx.$queryRaw<
    {
      at: string
      actor: string
      source: string
      entity: string
      target: string
      reason: string | null
      ticket: string | null
      before: Record<string, unknown> | null
      after: Record<string, unknown> | null
    }[]
  >`
 WITH ids AS (SELECT ${id}::text AS value UNION SELECT old_id FROM inventory.redirect WHERE entity=${entity} AND survivor=${id})
 SELECT at::text,actor,source,entity,target,reason,ticket,previous AS before,current_value AS after
 FROM inventory.event WHERE ${!id} OR (entity=${entity} AND target IN(SELECT value FROM ids)) OR (entity='redirect' AND target=${id} AND current_value->>'entity'=${entity}) OR
 (${entity}='managed' AND entity IN ('relationship','replacement','capture_owner') AND target IN(SELECT value FROM ids)) OR
 (entity='assignment' AND ((${entity}='managed' AND target IN(SELECT value FROM ids)) OR
 (${entity}='device' AND current_value->>'asset' IN(SELECT value FROM ids)))) ORDER BY id DESC LIMIT 200`
  const periods =
    entity === 'managed'
      ? await tx.$queryRaw<
          { name: string; ip: string | null; zone: string; started: string; ended: string | null }[]
        >`
 SELECT name,host(ip) ip,zone,started::text,ended::text FROM inventory.identity_period WHERE managed=${id} OR managed IN(SELECT old_id FROM inventory.redirect WHERE entity='managed' AND survivor=${id}) ORDER BY id DESC`
      : []
  const assignments =
    id && (entity === 'device' || entity === 'managed')
      ? await tx.$queryRaw<
          {
            asset: string
            managed: string
            member: number
            started: string
            ended: string | null
          }[]
        >`SELECT asset,managed,member,started::text,ended::text FROM inventory.assignment
 WHERE (${entity}='device' AND asset=${id}) OR (${entity}='managed' AND managed=${id}) OR CASE WHEN ${entity}='managed' THEN managed ELSE asset END IN(SELECT old_id FROM inventory.redirect WHERE entity=${entity} AND survivor=${id}) ORDER BY id DESC`
      : []
  const links =
    entity === 'managed'
      ? await tx.$queryRaw<
          { kind: string; ref: string; name: string; basis: string }[]
        >`SELECT r.kind,r.ref,coalesce(e.name,'Disconnected') name,r.basis FROM inventory.relationship r LEFT JOIN inventory.evidence e USING(kind,ref) WHERE r.managed=${id} ORDER BY r.kind,r.ref`
      : []
  const observations =
    entity === 'managed'
      ? await tx.$queryRaw<
          { feature: string; at: string; hardware: string | null; samples: number }[]
        >`
 SELECT c.feature::text,(c."collectedAt" AT TIME ZONE 'UTC')::text AS at,c.samples,
 (SELECT string_agg(coalesce(d."serialNumber",'NET-'||d.asset_no::text),', ' ORDER BY a.member)
 FROM inventory.assignment a JOIN device d ON d.id=a.asset WHERE a.managed=p.managed
 AND a.started<=c."collectedAt" AT TIME ZONE 'UTC' AND (a.ended IS NULL OR a.ended>c."collectedAt" AT TIME ZONE 'UTC')) hardware
 FROM inventory.legacy_period p JOIN legacy_ingest_receipt c ON c."deviceId"=p.ref
 AND c."collectedAt">=p.started AT TIME ZONE 'UTC' AND (p.ended IS NULL OR c."collectedAt"<p.ended AT TIME ZONE 'UTC')
 WHERE p.managed=${id} OR p.managed IN(SELECT old_id FROM inventory.redirect WHERE entity='managed' AND survivor=${id})
 ORDER BY c."collectedAt" DESC,c.id DESC LIMIT 10`
      : []
  return { events, periods, assignments, links, observations }
}
