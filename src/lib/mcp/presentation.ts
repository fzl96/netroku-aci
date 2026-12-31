import type { Tool } from './catalog'
import type { ObjectInput } from './objects'

export type Row = Record<string, unknown>
export type Result = {
  rows: Row[] | null
  total: number
  uncertainSources: number
  fallback: boolean
  sync: { freshness: string }[] | null
  leafResolution?: string
  peerGroups?: { tenant: string; epgIds: string[] }[] | null
}

export function inventoryLog(args: ObjectInput) {
  const { filters, ...rest } = args
  return {
    ...Object.fromEntries(Object.keys(rest).map((k) => [k, '[redacted]'])),
    ...(filters
      ? {
          filters: Object.fromEntries(
            Object.entries(filters).map(([key, rules]) => [
              key,
              rules.map(({ field, operator }) => ({ field, operator, value: '[redacted]' })),
            ]),
          ),
        }
      : {}),
  }
}

function path(tool: Tool, row: Row) {
  if (row.sid) {
    const aci = row.source === 'aci'
    const search = new URLSearchParams({
      [aci ? 'apic' : 'device']: String(row.sid),
      mac: String(row.mac),
      status: row.status === 'active' ? 'active' : aci ? 'active,historical' : 'all',
    })
    return (aci ? '/endpoints' : '/legacy/endpoints') + '?' + search
  }
  if (!row.id) return
  if (tool === 'search_inventory_devices' || tool === 'get_inventory_device_details')
    return '/inventory/devices/' + encodeURIComponent(String(row.id))
  const bd = tool === 'search_bds' || tool === 'get_bd_details'
  const id = tool === 'list_epg_bindings' ? row.epgId : row.id
  return (
    (bd ? '/bds?' : '/epgs?') +
    new URLSearchParams({ apic: String(row.apicId), recordId: String(id) })
  )
}

export function present(tool: Tool, result: Result, links: boolean, offset: number) {
  const rows = (result.rows ?? []).map((row) => {
    const fields = { ...row }
    delete fields.sid
    const href = links && path(tool, row)
    if (href)
      fields.link = process.env.BETTER_AUTH_URL
        ? new URL(href, process.env.BETTER_AUTH_URL).href
        : href
    return fields
  })
  const warnings: string[] = []
  if (result.uncertainSources)
    warnings.push(
      'Some sources are stale or have unknown freshness. Check sync before drawing conclusions.',
    )
  if (
    rows.some(
      (r) =>
        r.resolved === false ||
        Number(r.knownEpgs) > Number(r.resolvedEpgs) ||
        (r.bridgeDomain && !r.bdId) ||
        r.bridgeDomainState === 'unformed',
    )
  )
    warnings.push(
      'Some BD or EPG relationships are unresolved. Missing details do not establish absence.',
    )
  if (rows.some((r) => r.contractIdentityVerified === false))
    warnings.push(
      'Unverified contract name matches only. Tenant ownership and connectivity are unknown.',
    )
  if (rows.some((r) => r.pathType === 'unknown'))
    warnings.push('Some static paths cannot be resolved to a leaf or port.')
  if (
    (result.leafResolution && result.leafResolution !== 'linked') ||
    rows.some((r) => ['pending', 'absent', 'conflict', 'unknown'].includes(String(r.linkState)))
  )
    warnings.push(
      'Inventory linkage is incomplete. Check leafResolution or linkState before attributing a location.',
    )
  return {
    ...result,
    rows,
    nextOffset: offset + rows.length < result.total ? offset + rows.length : null,
    warning: warnings.join(' ') || undefined,
    history:
      tool === 'get_endpoint_history'
        ? 'Recorded placements in UTC. Changes between snapshots are inferred.'
        : undefined,
  }
}
