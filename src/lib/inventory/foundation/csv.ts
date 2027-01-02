import Papa from 'papaparse'
import { record } from './validation'
import type { Entity } from './fields'
import type { Registry } from './registry'

const columns: Record<Entity, string[]> = {
  assets: [
    'name',
    'kind',
    'vendor',
    'model',
    'serial',
    'tag',
    'status',
    'height',
    'site',
    'location',
    'rack',
    'position',
    'notes',
  ],
  managed: ['name', 'kind', 'ip', 'platform', 'status', 'site', 'zone'],
  sites: ['name', 'classification', 'code', 'region', 'city', 'address', 'latitude', 'longitude'],
  catalog: ['vendor', 'model', 'kind', 'family', 'aliases', 'height', 'stackable'],
}
export function csv(entity: Entity, records: Record<string, unknown>[], data: Registry) {
  const keys =
    records.length && entity === 'assets' ? ['number', ...columns.assets] : columns[entity]
  const sites = new Map(data.sites.map((s) => [s.id, s.name]))
  const racks = new Map(data.racks.map((r) => [r.id, r.name]))
  return Papa.unparse(
    {
      fields: keys,
      data: records.map((row) =>
        keys.map((key) => {
          const v = row[key]
          if (key === 'site') return sites.get(String(v)) ?? ''
          if (key === 'zone') return data.zones.find((z) => z.id === v)?.name ?? ''
          if (key === 'rack') return racks.get(String(v)) ?? ''
          return Array.isArray(v) ? v.join(', ') : v
        }),
      ),
    },
    { escapeFormulae: true },
  )
}

export function parseRegistration(entity: Entity, contents: string, data: Registry) {
  if (contents.length > 600000) throw Error('Split the file into smaller batches under 600 KB.')
  const parsed = Papa.parse<Record<string, string>>(contents, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.trim().toLowerCase(),
    transform: (v) => v.trim(),
  })
  if (parsed.errors.length) throw Error(parsed.errors[0].message)
  if (!parsed.data.length || parsed.data.length > 2000) throw Error('Supply 1 to 2,000 rows.')
  const unknown = parsed.meta.fields?.find((k) => !columns[entity].includes(k))
  if (unknown) throw Error('Unknown column ' + unknown + '. Download a template first.')
  const serials = new Set(data.assets.flatMap((a) => (a.serial ? [a.serial.toLowerCase()] : [])))
  const tags = new Set(data.assets.flatMap((a) => (a.tag ? [a.tag.toLowerCase()] : [])))
  const ips = new Set(data.managed.map((m) => [m.zone ?? 'default', m.ip].join('/')))
  const rows = parsed.data.map((fields, i) => {
    const row: Record<string, unknown> = { ...fields, entity }
    const invalid = (msg: string) => {
      throw Error('Row ' + (i + 2) + ' · ' + msg)
    }
    if (entity === 'sites') {
      row.classification = fields.classification || 'Other'
      row.latitude = fields.latitude ? Number(fields.latitude) : null
      row.longitude = fields.longitude ? Number(fields.longitude) : null
      if (!fields.name || !data.types.includes(String(row.classification)))
        invalid('Check the site name and type.')
    }
    if (entity === 'catalog' || entity === 'assets') {
      if (!fields.vendor || !fields.kind) invalid('Vendor and type are required.')
      row.height = Number(fields.height || 1)
    }
    if (entity === 'catalog') {
      row.aliases =
        fields.aliases
          ?.split(',')
          .map((a) => a.trim())
          .filter(Boolean) ?? []
      if (fields.stackable && !['true', 'false'].includes(fields.stackable.toLowerCase()))
        invalid('Use true or false for stackable.')
      row.stackable = fields.stackable?.toLowerCase() === 'true'
    }
    if (entity === 'assets' || entity === 'managed') {
      const sites = fields.site
        ? data.sites.filter((s) => s.name.toLowerCase() === fields.site.toLowerCase())
        : []
      if (fields.site && sites.length !== 1) invalid('Choose an existing, unambiguous site name.')
      row.site = sites[0]?.id ?? null
      if (entity === 'assets') {
        const racks = fields.rack
          ? data.racks.filter((r) => r.site === row.site && r.name === fields.rack)
          : []
        if (fields.rack && racks.length !== 1) invalid('Choose an existing rack at this site.')
        row.rack = racks[0]?.id ?? null
        row.position = fields.position ? Number(fields.position) : null
        row.status = fields.status || 'IN_STOCK'
      } else {
        if (!fields.name) invalid('Hostname is required.')
        row.kind = fields.kind || 'Standalone'
        row.status = fields.status || 'PLANNED'
        row.ip = fields.ip || null
        if (fields.zone) {
          const matches = data.zones.filter(
            (z) => z.name.toLowerCase() === fields.zone.toLowerCase(),
          )
          if (matches.length !== 1) invalid('Choose an existing network zone.')
          row.zone = matches[0].id
        } else delete row.zone
        row.members = []
      }
    }
    const result = record.safeParse(row)
    if (!result.success) {
      const issue = result.error.issues[0]
      invalid(issue.path.join(' / ') + ' · ' + issue.message)
    }
    if (entity === 'assets') {
      if (row.position && !row.rack) invalid('Choose a rack before setting a U position.')
      if (fields.kind === 'Unclassified') invalid('Choose an equipment type.')
      for (const [key, seen] of [
        ['serial', serials],
        ['tag', tags],
      ] as const) {
        const value = fields[key]?.toLowerCase()
        if (!value) continue
        if (seen.has(value)) invalid('Duplicate ' + key + '.')
        seen.add(value)
      }
    }
    if (entity === 'managed' && fields.ip) {
      const address = [row.zone ?? 'default', fields.ip].join('/')
      if (ips.has(address)) invalid('Management IP already in use.')
      ips.add(address)
    }
    return row
  })
  if (new TextEncoder().encode(JSON.stringify(rows)).length > 900000)
    throw Error('Split this batch into smaller files.')
  return rows
}
