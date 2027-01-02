import { Prisma } from '@prisma/client'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { digest, type Registry, type Tx } from '../foundation/registry'
import { serialKey } from '../sources/identity'

export type Evidence = {
  kind: 'ACI' | 'LEGACY' | 'BACKUP'
  ref: string
  name: string
  ip: string | null
  serial: string | null
  asset: string | null
  stack: string | null
  available: boolean
  conflict: string | null
  linked: string | null
}
const key = (s: string) => s.trim().toLowerCase()
const address = (s: string | null) => {
  const ip = s?.split('/')[0].trim()
  return ip && isIP(ip) ? ipaddr.parse(ip).toString() : null
}
const unique = <T>(values: T[]) => Array.from(new Set(values))
function index<T>(rows: T[], field: (value: T) => string | null) {
  const map = new Map<string, T[]>()
  for (const row of rows) {
    const k = field(row)
    if (!k) continue
    if (!map.has(k)) map.set(k, [])
    map.get(k)!.push(row)
  }
  return (k: string | null) => (k ? (map.get(k) ?? []) : [])
}

export function matchLive(data: Registry, evidence: Evidence[]) {
  const assets = new Map(data.assets.map((a) => [a.id, a]))
  const managed = new Map(data.managed.map((m) => [m.id, m]))
  const serials = index(data.assets, (a) => serialKey(a.serial))
  const stacks = index(data.assets, (a) => a.stack)
  const current = data.managed.filter((m) => m.zone === 'default' && m.status !== 'DECOMMISSIONED')
  const ips = index(current, (m) => address(m.ip))
  const names = index(current, (m) => key(m.name))
  const physicalIps = index(data.assets, (a) => address(a.ip))
  const sourceIps = index(evidence, (s) => address(s.ip))
  const sourceSerials = index(evidence, (s) => serialKey(s.serial))
  return evidence.map((s) => {
    const ip = address(s.ip),
      name = key(s.name),
      serial = serialKey(s.serial)
    const row = { ...s, ip, id: digest([s.kind, s.ref]) }
    const result = (
      status: 'Review' | 'Ready' | 'Linked' | 'Create',
      basis: string,
      owner: string | null = s.linked,
    ) => ({ ...row, status, basis, owner })
    const review = (reason: string) => result('Review', reason)
    if (s.conflict) return review(s.conflict)
    if (!s.available && !s.linked && !s.asset && !s.stack) return review('Source inactive')
    const physical = s.asset ? [assets.get(s.asset)] : stacks(s.stack)
    const primary = unique(physical.map((a) => a?.managed))
    if ((s.asset || s.stack) && (!primary[0] || primary.length !== 1))
      return review('Assign linked hardware first')
    const matches = serials(serial)
    if (matches.length > 1) return review('Duplicate serial')
    const bySerial = matches[0]?.managed
    if (matches.length && !bySerial) return review('Serial belongs to unassigned hardware')
    const byIp = ips(ip)[0]
    const pair = byIp && key(byIp.name) === name ? byIp.id : null
    const owners = unique(
      [s.linked, primary[0], bySerial, byIp?.id].filter((v): v is string => !!v),
    )
    if (owners.length > 1) return review('Conflicting owners')
    const owner = s.linked || primary[0] || bySerial || pair
    if (owner) {
      const m = managed.get(owner)
      if (!m || m.status === 'DECOMMISSIONED') return review('Inactive owner')
      if (
        serial &&
        m.members.length &&
        !m.members.some((a) => serialKey(assets.get(a.asset)?.serial) === serial)
      )
        return review('Unverified serial · check replacement')
      if (s.asset && serial && serial !== serialKey(assets.get(s.asset)?.serial))
        return review('Linked serial changed')
      if (s.linked)
        return result(
          'Linked',
          s.asset || s.stack ? 'Existing hardware link' : 'Additional evidence',
        )
      return result(
        'Ready',
        primary[0] ? 'Existing hardware link' : bySerial ? 'Serial' : 'Hostname and IP',
        owner,
      )
    }
    if (!s.available || !name || name.length > 128 || !ip) return review('Missing active identity')
    if (byIp || names(name).length || physicalIps(ip).length)
      return review('Partial inventory match')
    if (s.kind === 'ACI') return review('Register APIC hardware first')
    const peers = sourceIps(ip)
    if (
      peers.some(
        (p) =>
          p.kind === 'ACI' ||
          key(p.name) !== name ||
          p.conflict ||
          p.asset ||
          p.stack ||
          p.linked ||
          !p.available,
      ) ||
      unique(peers.map((p) => serialKey(p.serial)).filter(Boolean)).length > 1 ||
      sourceSerials(serial).some((p) => address(p.ip) !== ip)
    )
      return review('Conflicting collection targets')

    return result('Create', 'New standalone device')
  })
}

export async function livePlan(tx: Tx, data: Registry) {
  const evidence = await tx.$queryRaw<
    Evidence[]
  >`SELECT kind,ref,coalesce(e.name,'Missing source · '||ref) AS name,e.ip,e.serial,e.asset,e.stack,coalesce(e.available,false) available,
 CASE WHEN e.ref IS NULL THEN 'Source removed' ELSE e.conflict END conflict,r.managed AS linked FROM inventory.evidence e
 FULL JOIN inventory.relationship r USING(kind,ref) ORDER BY kind,ref`
  const rows = matchLive(data, evidence)
  return { rows, token: digest([rows, data.managed, data.assets.map((a) => [a.id, a.updated])]) }
}
export type LiveRow = ReturnType<typeof matchLive>[number]
export type Range = { from?: string; through?: string }
export function dateFilter(range: Range) {
  return Prisma.sql`WHERE (${range.from ?? null}::date IS NULL OR coalesce(archive_date,(collected AT TIME ZONE 'Asia/Jakarta')::date)>=${range.from ?? null}::date)
 AND (${range.through ?? null}::date IS NULL OR coalesce(archive_date,(collected AT TIME ZONE 'Asia/Jakarta')::date)<=${range.through ?? null}::date)`
}
export async function historicalPlan(tx: Tx, range: Range = {}, snapshot = false) {
  const source = snapshot ? Prisma.sql`pg_temp.review_captures` : Prisma.sql`inventory.unowned`
  const groups = await tx.$queryRaw<
    {
      ref: string
      name: string
      site: string
      ip: string | null
      owner: string | null
      ambiguous: boolean
      first: string
      last: string
      count: number
      checksum: string
    }[]
  >`SELECT device ref,name,site,ip,candidate AS owner,ambiguous,min(coalesce(archive_date,(collected AT TIME ZONE 'Asia/Jakarta')::date))::text AS first,max(coalesce(archive_date,(collected AT TIME ZONE 'Asia/Jakarta')::date))::text AS last,
 count(*)::int AS count,sum(hashtextextended(id,0))::text AS checksum
 FROM ${source} ${dateFilter(range)} GROUP BY device,name,site,ip,candidate,ambiguous ORDER BY device,name,candidate,ambiguous`
  const rows = groups.map((g) => ({
    ...g,
    id: digest(g),
    kind: 'History' as const,
    status: g.owner ? ('Ready' as const) : ('Review' as const),
    basis: g.ambiguous
      ? 'Overlapping identities'
      : g.owner
        ? 'Historical hostname and IP'
        : 'No matching period',
  }))
  return { rows, range, token: digest([rows, range.from, range.through]) }
}

export async function replacements(tx: Tx) {
  return tx.$queryRaw<
    {
      id: string
      managed: string
      outgoing: string
      incoming: string
      member: number
      expected: string
      starts: string
      expires: string
      state: string
      disposition: string
    }[]
  >`
 SELECT id,managed,outgoing,incoming,member,expected,starts::text,expires::text,state,disposition::text FROM inventory.replacement
 WHERE state='Approved' ORDER BY expires,id`
}

export function health(data: Registry, rows: LiveRow[]) {
  const issues: { category: string; name: string; detail: string; href: string }[] = []
  const linked = index(rows, (r) => r.linked)
  const serials = index(data.assets, (a) => serialKey(a.serial))
  const names = index(
    data.managed.filter((m) => m.status !== 'DECOMMISSIONED'),
    (m) => key(m.name),
  )
  for (const a of data.assets) {
    if (['DISPOSED', 'RETIRED'].includes(a.status)) continue
    const add = (category: string, detail: string) =>
      issues.push({
        category,
        name: a.number + ' · ' + a.name,
        detail,
        href: '/inventory/assets/' + a.id,
      })
    if (!serialKey(a.serial)) add('Identity', 'Missing serial')
    if (!a.site) add('Location', 'Missing site')
    if (serials(serialKey(a.serial)).length > 1) add('Duplicates', 'Repeated serial')
    if (
      (a.managed && !['ACTIVE', 'MAINTENANCE', 'STAGING', 'PLANNED'].includes(a.status)) ||
      a.status === 'LOST'
    )
      add('Lifecycle', a.status)
  }
  for (const m of data.managed) {
    if (m.status === 'DECOMMISSIONED') continue
    const add = (category: string, detail: string) =>
      issues.push({ category, name: m.name, detail, href: '/inventory/managed/' + m.id })
    if (names(key(m.name)).length > 1) add('Duplicates', 'Shared hostname · verify before merging')
    if (!m.site) add('Location', 'Missing site')
    if (m.status !== 'ACTIVE') continue
    if (!m.ip) add('Identity', 'Missing management IP')
    if (!m.members.length) add('Identity', 'No hardware assigned')
    const services = linked(m.id).filter((r) => r.status === 'Linked' && r.available)
    if (!services.some((r) => r.kind !== 'BACKUP')) add('Coverage', 'No current monitoring link')
    if (!services.some((r) => r.kind === 'BACKUP' || r.kind === 'ACI'))
      add('Coverage', 'No live backup link')
  }
  for (const r of rows)
    if (r.status === 'Review' || (!r.available && r.linked))
      issues.push({
        category: 'Ownership',
        name: r.name,
        detail: r.kind + ' · ' + (r.available ? r.basis : 'Source inactive'),
        href: '/inventory/discovered?q=' + encodeURIComponent(r.name) + '&view=live',
      })
  return issues
}
