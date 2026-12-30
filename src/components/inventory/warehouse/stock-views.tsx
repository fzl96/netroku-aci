import { IconAlertTriangle, IconArrowBackUp } from '@tabler/icons-react'
import { memo, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import type {
  StockAction,
  StockLocation,
  StockMove,
  StockUnit,
  WarehouseStock,
} from '@/lib/inventory/warehouse/stock'
import { DENSE_TABLE_HEAD_CLS, TABLE_SCROLL_CLS } from '@/lib/ui-classes'
import { cn } from '@/lib/utils'

export type Selection = {
  ids: Set<number>
  /** Undefined for people who can only read. */
  pick?: (ids: number[], on: boolean) => void
}

/** Text that stays readable on the colour a location has in the sheet. */
function paint(color: string) {
  if (!color) return undefined
  const [r, g, b] = [1, 3, 5].map((at) => (parseInt(color.slice(at, at + 2), 16) / 255) ** 2.2)
  // Above this luminance black has more contrast than white.
  const light = r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179
  return { backgroundColor: color, color: light ? '#111' : '#fff' }
}

export function LocationTag({ location }: { location?: StockLocation }) {
  if (!location) return '-'
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        style={paint(location.color)}
        className="min-w-6 rounded border border-border px-1 text-center text-[10px] font-semibold"
      >
        {location.code || '?'}
      </span>
      {location.name}
    </span>
  )
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const cells = [...event.currentTarget.querySelectorAll('button')]
  const at = cells.indexOf(event.target as HTMLButtonElement)
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: cells.length - 1 }[event.key]
  if (at < 0 || next === undefined || !cells[next]) return
  event.preventDefault()
  cells[next].focus()
}

// Memoised: a warehouse can show thousands of cells and a click changes one.
const Cell = memo(function Cell({
  unit,
  place,
  on,
  pick,
}: {
  unit: StockUnit
  place?: StockLocation
  on: boolean
  pick: Selection['pick']
}) {
  const title = [unit.serial, place?.name, unit.note, ...unit.flags.map(({ text }) => text)]
    .filter(Boolean)
    .join('\n')
  return (
    <button
      type="button"
      title={title}
      aria-label={title.replaceAll('\n', ', ')}
      aria-pressed={pick ? on : undefined}
      onClick={() => pick?.([unit.id], !on)}
      style={paint(place?.color ?? '')}
      className={cn(
        'relative flex h-10 w-14 flex-col items-center justify-center rounded-md border border-black/20 text-[11px] leading-tight outline-none focus-visible:ring-2 focus-visible:ring-primary dark:border-white/20',
        !pick && 'cursor-default',
        on && 'ring-2 ring-primary ring-offset-2 ring-offset-card focus-visible:ring-4',
      )}
    >
      <span className="text-[9px]">{place?.code}</span>
      <span className="font-mono font-semibold">{unit.serial.slice(-4)}</span>
      {unit.flags.length > 0 && (
        <IconAlertTriangle size={11} className="absolute top-0.5 right-0.5" />
      )}
    </button>
  )
})

export function Rack({
  stock,
  units,
  places,
  selection: { ids, pick },
  add,
}: {
  stock: WarehouseStock
  units: StockUnit[]
  places: Map<string, StockLocation>
  selection: Selection
  add: (model: string) => void
}) {
  const byModel = Map.groupBy(units, (unit) => unit.model)
  return stock.kinds.map((kind) => {
    const models = stock.models.filter((model) => model.kind === kind && byModel.has(model.name))
    if (!models.length) return null
    const total = models.reduce((sum, { name }) => sum + byModel.get(name)!.length, 0)
    return (
      <section key={kind} aria-label={kind} className="border-t border-border p-4 first:border-t-0">
        <h2 className="text-sm font-semibold">
          {kind} <span className="font-normal text-subtle tabular-nums">· {total} units</span>
        </h2>
        {models.map(({ name }) => {
          const shelf = byModel.get(name)!
          const all = shelf.every(({ id }) => ids.has(id))
          return (
            <div key={name} className="grid gap-2 py-3 md:grid-cols-[13rem_1fr] md:gap-4">
              <div className="text-xs">
                <p className="font-medium break-words">{name || 'Not recorded'}</p>
                <p className="text-subtle tabular-nums">{shelf.length} units</p>
                {pick && (
                  <p className="-ml-2">
                    <Button
                      variant="link"
                      size="xs"
                      aria-label={`${all ? 'Clear' : 'Select all'} ${name}`}
                      onClick={() =>
                        pick(
                          shelf.map(({ id }) => id),
                          !all,
                        )
                      }
                    >
                      {all ? 'Clear' : 'Select all'}
                    </Button>
                    <Button
                      variant="link"
                      size="xs"
                      aria-label={`Add ${name}`}
                      onClick={() => add(name)}
                    >
                      Add
                    </Button>
                  </p>
                )}
              </div>
              <div
                role="group"
                aria-label={`Units of ${name}`}
                onKeyDown={moveFocus}
                className="flex flex-wrap content-start gap-1.5"
              >
                {shelf.map((unit) => (
                  <Cell
                    key={unit.id}
                    unit={unit}
                    place={places.get(unit.location)}
                    on={ids.has(unit.id)}
                    pick={pick}
                  />
                ))}
              </div>
            </div>
          )
        })}
      </section>
    )
  })
}

export function UnitTable({
  units,
  places,
  selection: { ids, pick },
  label,
}: {
  units: StockUnit[]
  places: Map<string, StockLocation>
  selection: Selection
  label: string
}) {
  const all = units.length > 0 && units.every(({ id }) => ids.has(id))
  const cell = 'px-4 py-2.5'
  return (
    <div className={TABLE_SCROLL_CLS} tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-xs">
        <thead>
          <tr>
            {pick && (
              <th scope="col" className={DENSE_TABLE_HEAD_CLS}>
                <input
                  type="checkbox"
                  aria-label="Select all rows"
                  checked={all}
                  onChange={() =>
                    pick(
                      units.map(({ id }) => id),
                      !all,
                    )
                  }
                />
              </th>
            )}
            {['Serial number', 'Model', 'Location', 'Note', 'Updated'].map((name) => (
              <th key={name} scope="col" className={DENSE_TABLE_HEAD_CLS}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {units.map((unit) => (
            <tr
              key={unit.id}
              className={cn(
                'border-t border-border hover:bg-muted/50',
                ids.has(unit.id) && 'bg-primary/5',
              )}
            >
              {pick && (
                <td className={cell}>
                  <input
                    type="checkbox"
                    aria-label={`Select ${unit.serial}`}
                    checked={ids.has(unit.id)}
                    onChange={() => pick([unit.id], !ids.has(unit.id))}
                  />
                </td>
              )}
              <th scope="row" className={cn(cell, 'text-left font-medium')}>
                <span className="font-mono whitespace-nowrap">{unit.serial || 'Not recorded'}</span>
                {unit.flags.map(({ type, text }) => (
                  <span
                    key={type}
                    className="mt-1 flex items-center gap-1 font-normal text-[var(--warning-text)]"
                  >
                    <IconAlertTriangle size={12} className="shrink-0" />
                    {text}
                  </span>
                ))}
              </th>
              <td className={cn(cell, 'whitespace-nowrap')}>{unit.model || '-'}</td>
              <td className={cell}>
                <LocationTag location={places.get(unit.location)} />
              </td>
              <td className={cn(cell, 'min-w-40')}>{unit.note || '-'}</td>
              <td className={cn(cell, 'whitespace-nowrap')}>{unit.updated || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const ACTIONS: Record<StockAction, string> = {
  add: 'Added',
  out: 'Taken out',
  move: 'Moved',
  edit: 'Edited',
  return: 'Returned to stock',
  unsite: 'Removed from a branch',
}

function describe(move: StockMove, places: Map<string, StockLocation>) {
  const name = (key: string) => places.get(key)?.name ?? key
  const [unit] = move.units
  if (!unit) return ''
  if (move.action === 'out') return [move.reason, move.destination].filter(Boolean).join(', ')
  if (move.action !== 'edit') return unit.location ? `to ${name(unit.location)}` : ''
  const { from } = unit
  if (!from) return ''
  const changes = [
    from.serial !== unit.serial && `serial number was ${from.serial}`,
    from.model !== unit.model && `model was ${from.model}`,
    from.location !== unit.location && `location was ${name(from.location)}`,
  ].filter(Boolean)
  return changes.join(', ') || 'note'
}

export function History({
  moves,
  places,
  undo,
  busy,
}: {
  moves: StockMove[]
  places: Map<string, StockLocation>
  undo?: (batch: string) => void
  busy: boolean
}) {
  const format = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
  if (!moves.length)
    return <p className="p-6 text-center text-xs text-subtle">No changes recorded yet.</p>
  return (
    <ol className="divide-y divide-border">
      {moves.map((move) => (
        <li
          key={move.batch}
          className="grid items-start gap-2 p-4 text-xs sm:grid-cols-[9rem_1fr_auto] sm:gap-4"
        >
          <time
            dateTime={new Date(move.time * 1000).toISOString()}
            className="text-subtle tabular-nums"
            suppressHydrationWarning
          >
            {format.format(move.time * 1000)}
          </time>
          <div className={cn('min-w-0 space-y-1', move.undone && 'text-subtle line-through')}>
            <p>
              <span className="font-semibold">
                {ACTIONS[move.action]} · {move.count} {move.count === 1 ? 'unit' : 'units'}
              </span>{' '}
              {describe(move, places)}
            </p>
            <p className="font-mono break-words">
              {move.units.map(({ serial }) => serial).join('  ')}
              {move.count > move.units.length && `  +${move.count - move.units.length}`}
            </p>
            {move.note && <p>{move.note}</p>}
            <p className="text-subtle">
              {move.models.join(', ')}
              {move.who && ` · by ${move.who}`}
            </p>
          </div>
          {move.undone ? (
            <span className="text-subtle">Undone</span>
          ) : (
            undo && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`Undo ${ACTIONS[move.action].toLowerCase()} ${move.units[0]?.serial ?? ''}`}
                onClick={() => undo(move.batch)}
              >
                <IconArrowBackUp />
                Undo
              </Button>
            )
          )}
        </li>
      ))}
    </ol>
  )
}
