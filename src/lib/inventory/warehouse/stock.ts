import { z } from 'zod'

export type StockFlag = { type: 'dup' | 'near' | 'len' | 'loc'; text: string }
export type StockUnit = {
  id: number
  serial: string
  model: string
  location: string
  inStock: boolean
  note: string
  updated: string
  flags: StockFlag[]
}
export type StockLocation = {
  key: string
  code: string
  name: string
  color: string
  /** False for a place that only appears in old rows. New units cannot go there. */
  listed: boolean
}
export type StockAction = 'add' | 'out' | 'move' | 'edit' | 'return' | 'unsite'
type Snapshot = { serial: string; model: string; location: string }
export type StockMove = {
  batch: string
  time: number
  action: StockAction
  reason: string
  destination: string
  note: string
  who: string
  undone: boolean
  count: number
  models: string[]
  /** The first units only. An import can hold thousands. */
  units: (Snapshot & { from: Snapshot | null })[]
  /** Ids of added units, for the list of recent units. */
  added: number[]
}
export type WarehouseStock = {
  units: StockUnit[]
  models: { name: string; kind: string }[]
  kinds: string[]
  locations: StockLocation[]
  moves: StockMove[]
  maxBatch: number
}

export const SERIAL = /^[A-Z0-9][A-Z0-9-]{4,31}$/

/** Reasons as the source stores them, with the label Netroku shows. */
export const OUT_REASONS = {
  'Dipasang di site': 'Installed at a site',
  'Dipinjam / testing': 'Borrowed or testing',
  RMA: 'RMA',
  Dikembalikan: 'Returned to its owner',
  'Rusak / dibuang': 'Broken or disposed',
  Lainnya: 'Other',
} as const
export type OutReason = keyof typeof OUT_REASONS
/** The only reason that needs no destination. */
export const DISPOSED: OutReason = 'Rusak / dibuang'

const KIND_LABELS: Record<string, string> = { 'Modul & power': 'Modules and power' }
const ACTIONS: StockAction[] = ['add', 'out', 'move', 'edit', 'return', 'unsite']

const text = z.union([z.string(), z.number(), z.null()]).optional()
const snapshot = z.object({ sn: text, model: text, loc: text })
const sourceSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.number().int(),
        sn: text,
        model: text,
        loc: text,
        status: text,
        note: text,
        updated: text,
        flags: z.array(z.object({ t: z.string(), m: text })).default([]),
      }),
    )
    .max(50_000),
  models: z.array(z.object({ name: text, kind: text })).default([]),
  kinds: z.array(z.string()).default([]),
  max_batch: z.number().int().positive().default(200),
  locations: z.array(z.object({ key: text, code: text, name: text, color: text })).default([]),
  moves: z
    .array(
      z.object({
        batch: text,
        ts: z.number().default(0),
        action: z.string(),
        reason: text,
        dest: text,
        note: text,
        who: text,
        undone: z.boolean().default(false),
        items: z.array(snapshot.extend({ id: z.number(), from: snapshot.nullish() })).default([]),
      }),
    )
    .default([]),
})

const clean = (value: unknown) =>
  String(value ?? '')
    .trim()
    .slice(0, 300)
const kindLabel = (kind: string) => KIND_LABELS[kind] ?? kind
const withoutEmail = (value: unknown) =>
  clean(value)
    .replace(/[^\s/]+@[^\s/]+/g, '')
    .split('/')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' · ')

function flagText(type: string, message: string, serial: string): string {
  if (type === 'dup') return 'Another unit in stock has the same serial number'
  if (type === 'near') return `Looks like ${message.replace(/^Mirip dengan\s*/, '')}`
  if (type === 'len') return `Has ${serial.length} characters. Most serial numbers have 11`
  return 'Its location is not in the location list'
}

/** Turns the stock source response into the page data. Unknown fields are dropped. */
export function parseStock(body: unknown): WarehouseStock {
  const source = sourceSchema.parse(body)
  const locations = source.locations.map(({ key, code, name, color }) => ({
    key: clean(key),
    code: clean(code),
    name: clean(name) || clean(key),
    color: /^#[0-9a-f]{6}$/i.test(clean(color)) ? clean(color) : '',
    listed: !/^x\d+$/.test(clean(key)),
  }))
  const models = source.models.map(({ name, kind }) => ({
    name: clean(name),
    kind: kindLabel(clean(kind)) || 'Other',
  }))
  const kinds = [...new Set([...source.kinds.map(kindLabel), ...models.map(({ kind }) => kind)])]
  const place = ({ sn, model, loc }: z.infer<typeof snapshot>): Snapshot => ({
    serial: clean(sn).toUpperCase(),
    model: clean(model),
    location: clean(loc),
  })
  return {
    models,
    kinds,
    locations,
    maxBatch: source.max_batch,
    units: source.items.map((item) => {
      const unit = place(item)
      return {
        id: item.id,
        ...unit,
        inStock: item.status !== 'out',
        note: clean(item.note),
        updated: clean(item.updated),
        flags: item.flags.map(({ t, m }) => ({
          type: (['dup', 'near', 'len'].includes(t) ? t : 'loc') as StockFlag['type'],
          text: flagText(t, clean(m), unit.serial),
        })),
      }
    }),
    moves: source.moves.map((move) => ({
      batch: clean(move.batch),
      time: move.ts,
      action: ACTIONS.find((action) => action === move.action) ?? 'edit',
      reason: OUT_REASONS[clean(move.reason) as OutReason] ?? clean(move.reason),
      destination: clean(move.dest),
      note: clean(move.note),
      who: withoutEmail(move.who),
      undone: move.undone,
      count: move.items.length,
      models: [...new Set(move.items.map((item) => clean(item.model)))].slice(0, 3),
      units: move.items.slice(0, 6).map((item) => ({
        ...place(item),
        from: item.from ? place(item.from) : null,
      })),
      added: move.action === 'add' ? move.items.map(({ id }) => id) : [],
    })),
  }
}

/** Serial numbers from pasted text or a barcode scanner, one entry per word. */
export function parseSerials(value: string) {
  const words = value
    .toUpperCase()
    .split(/[\s,;]+/)
    .filter(Boolean)
  const serials = [...new Set(words)]
  return {
    serials: serials.filter((serial) => SERIAL.test(serial)),
    invalid: serials.filter((serial) => !SERIAL.test(serial)),
  }
}

/** Same letters after swapping the ones that are easy to misread. */
const skeleton = (serial: string) =>
  serial.replace(/[OISB]/g, (c) => ({ O: '0', I: '1', S: '5', B: '8' })[c]!)

/** Units in stock that an entered serial repeats or resembles. Only a warning. */
export function similarUnits(units: StockUnit[], serials: string[], except?: number) {
  const wanted = new Set(serials.map(skeleton))
  return units.filter(
    (unit) => unit.inStock && unit.id !== except && wanted.has(skeleton(unit.serial)),
  )
}

const DAY = 86_400_000
export function recentlyAdded(moves: StockMove[], now: number, days = 30): Set<number> {
  const ids = new Set<number>()
  for (const move of moves)
    if (!move.undone && move.action === 'add' && now - move.time * 1000 < days * DAY)
      for (const id of move.added) ids.add(id)
  return ids
}

export type StockFilter = {
  query: string
  location: string
  kind: string
  only: '' | 'check' | 'duplicate' | 'recent'
  out: boolean
}

export function filterUnits(
  stock: WarehouseStock,
  { query, location, kind, only, out }: StockFilter,
  recent: Set<number>,
): StockUnit[] {
  const kinds = new Map(stock.models.map((model) => [model.name, model.kind]))
  const names = new Map(stock.locations.map(({ key, name }) => [key, name]))
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return stock.units.filter((unit) => {
    const type = kinds.get(unit.model) ?? 'Other'
    if (unit.inStock === out) return false
    if (location && unit.location !== location) return false
    if (kind && type !== kind) return false
    if (only === 'check' && !unit.flags.length) return false
    if (only === 'duplicate' && !unit.flags.some(({ type }) => type === 'dup')) return false
    if (only === 'recent' && !recent.has(unit.id)) return false
    const line = [unit.serial, unit.model, type, names.get(unit.location), unit.note]
      .join('\n')
      .toLowerCase()
    return words.every((word) => line.includes(word))
  })
}

/** A spreadsheet must never run a cell of the export as a formula. */
const cell = (value: string) =>
  '"' + (/^[=+\-@\t\r]/.test(value) ? "'" + value : value).replace(/"/g, '""') + '"'

export function stockCsv(stock: WarehouseStock, units: StockUnit[]): string {
  const names = new Map(stock.locations.map(({ key, name }) => [key, name]))
  const kinds = new Map(stock.models.map(({ name, kind }) => [name, kind]))
  const rows = units.map((unit) => [
    unit.serial,
    unit.model,
    kinds.get(unit.model) ?? '',
    names.get(unit.location) ?? unit.location,
    unit.inStock ? 'In stock' : 'Taken out',
    unit.note,
    unit.flags.map(({ text }) => text).join('; '),
    unit.updated,
  ])
  return (
    '\ufeff' +
    [['Serial number', 'Model', 'Type', 'Location', 'Status', 'Note', 'Check', 'Updated'], ...rows]
      .map((row) => row.map(cell).join(','))
      .join('\r\n')
  )
}
