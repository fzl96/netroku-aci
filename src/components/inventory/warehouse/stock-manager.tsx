'use client'

import { useCallback, useDeferredValue, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  IconDownload,
  IconMapPin,
  IconPackageExport,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconX,
} from '@tabler/icons-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { changeWarehouse } from '@/lib/inventory/warehouse/actions'
import {
  buildWarehouseUrl,
  STOCK_VIEWS,
  type StockView,
  type WarehouseParams,
} from '@/lib/inventory/warehouse/params'
import {
  filterUnits,
  recentlyAdded,
  stockCsv,
  type StockFilter,
  type WarehouseStock,
} from '@/lib/inventory/warehouse/stock'
import type { StockChange } from '@/lib/inventory/warehouse/change'
import { SEARCH_INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { cn } from '@/lib/utils'
import { DisconnectSource } from './source-connection'
import { StockPanel, type Change, type Panel } from './stock-form'
import { History, Rack, UnitTable } from './stock-views'

const SHOWN = 300
const ONLY: [StockFilter['only'], string][] = [
  ['recent', 'Recently added'],
  ['check', 'Needs checking'],
  ['duplicate', 'Duplicates'],
]

function success(change: StockChange, count: number) {
  const units = `${count} ${count === 1 ? 'unit' : 'units'}`
  switch (change.action) {
    case 'add':
      return `${units} added`
    case 'out':
      return `${units} taken out`
    case 'move':
      return `${units} moved`
    case 'return':
      return `${units} returned to stock`
    case 'edit':
      return 'Unit updated'
    case 'undo':
      return 'Change undone'
    case 'addloc':
      return 'Location added'
    case 'delloc':
      return 'Location removed'
  }
}

export function StockManager({
  stock: loaded,
  readAt,
  admin,
  initial,
}: {
  stock: WarehouseStock
  readAt: number
  admin: boolean
  initial: WarehouseParams
}) {
  const router = useRouter()
  // The reply to a change holds the new stock, so the page does not load again.
  const [saved, setSaved] = useState<{ stock: WarehouseStock; readAt: number }>()
  const stock = saved && saved.readAt > readAt ? saved.stock : loaded
  const [view, setView] = useState(initial.view)
  const [query, setQuery] = useState(initial.query)
  const [location, setLocation] = useState('')
  const [kind, setKind] = useState('')
  const [only, setOnly] = useState<StockFilter['only']>('')
  const [limit, setLimit] = useState(SHOWN)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [panel, setPanel] = useState<Panel | null>(null)
  const [busy, start] = useTransition()

  const out = view === 'out'
  const search = useDeferredValue(query)
  const recent = useMemo(() => recentlyAdded(stock.moves, readAt), [stock, readAt])
  const places = useMemo(
    () => new Map(stock.locations.map((place) => [place.key, place])),
    [stock.locations],
  )
  const units = useMemo(
    () => filterUnits(stock, { query: search, location, kind, only: out ? '' : only, out }, recent),
    [stock, search, location, kind, only, out, recent],
  )
  const picked = stock.units.filter((unit) => selected.has(unit.id) && unit.inStock === !out)
  const visible = new Set(units.map(({ id }) => id))
  const hidden = picked.filter(({ id }) => !visible.has(id)).length
  const inStock = stock.units.filter((unit) => unit.inStock).length
  const shown = view === 'rack' ? units : units.slice(0, limit)

  function show(next: StockView, text = query) {
    setView(next)
    setQuery(text)
    setLimit(SHOWN)
    if ((next === 'out') !== out) setSelected(new Set())
    window.history.replaceState(null, '', buildWarehouseUrl({ view: next, query: text }))
  }

  const change: Change = async (body) => {
    const result = await changeWarehouse(body).catch(() => null)
    if (!result)
      return 'The server did not answer. Refresh and check the history before you try again.'
    if (!result.success) return result.error
    const { count, batch, warnings, ...next } = result.data
    setSaved(next)
    setSelected(new Set())
    const undoable = !['undo', 'addloc', 'delloc'].includes(body.action) && batch
    toast[warnings.length ? 'warning' : 'success'](success(body, count), {
      description: warnings.slice(0, 3).join('. ') || undefined,
      duration: warnings.length || undoable ? 10_000 : undefined,
      action: undoable ? { label: 'Undo', onClick: () => undo(batch) } : undefined,
    })
  }
  function undo(batch: string) {
    start(async () => {
      const refused = await change({ action: 'undo', batch })
      if (refused) toast.error(refused)
    })
  }

  function download() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(
      new Blob([stockCsv(stock, units)], { type: 'text/csv;charset=utf-8' }),
    )
    link.download = `warehouse-stock-${new Date().toISOString().slice(0, 10)}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
  }

  const pick = useCallback(
    (ids: number[], on: boolean) =>
      setSelected((current) => {
        const next = new Set(current)
        for (const id of ids)
          if (on) next.add(id)
          else next.delete(id)
        return next
      }),
    [],
  )
  const selection = { ids: selected, pick: admin ? pick : undefined }
  const filtered = !!(query || location || kind || (only && !out))
  const tooMany = picked.length > stock.maxBatch

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm">
          <span className="text-2xl font-semibold tabular-nums">{inStock}</span> units in stock
        </p>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => start(() => router.refresh())}
        >
          <IconRefresh className={cn(busy && 'animate-spin motion-reduce:animate-none')} />
          Refresh
        </Button>
        {view !== 'history' && (
          <Button size="sm" variant="outline" onClick={download} disabled={!units.length}>
            <IconDownload />
            Export CSV
          </Button>
        )}
        {admin && (
          <>
            <DisconnectSource />
            <Button size="sm" variant="outline" onClick={() => setPanel({ kind: 'locations' })}>
              <IconMapPin />
              Locations
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setPanel({ kind: 'out', units: out ? [] : picked })}
            >
              <IconPackageExport />
              Take out
            </Button>
            <Button size="sm" onClick={() => setPanel({ kind: 'add', model: '' })}>
              <IconPlus />
              Add units
            </Button>
          </>
        )}
      </div>

      <section
        aria-label="Stock"
        className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm"
      >
        <div className="space-y-3 border-b border-border p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="View" className="flex flex-wrap gap-1">
              {(Object.entries(STOCK_VIEWS) as [StockView, string][]).map(([key, label]) => (
                <Button
                  key={key}
                  size="sm"
                  variant={view === key ? 'secondary' : 'ghost'}
                  aria-pressed={view === key}
                  onClick={() => show(key)}
                >
                  {label}
                  {key === 'out' && (
                    <span className="text-subtle tabular-nums">{stock.units.length - inStock}</span>
                  )}
                </Button>
              ))}
            </div>
            {view !== 'history' && (
              <label className="relative w-full sm:ml-auto sm:w-72">
                <span className="sr-only">Search stock</span>
                <IconSearch size={13} className="absolute top-1/2 left-2.5 -translate-y-1/2" />
                <input
                  type="search"
                  value={query}
                  maxLength={200}
                  onChange={(event) => show(view, event.target.value)}
                  placeholder="Serial number, model, location or note"
                  className={SEARCH_INPUT_CLS}
                />
              </label>
            )}
          </div>
          {view !== 'history' && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Location"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                className={cn(SELECT_CLS, 'w-full py-1.5 text-xs sm:w-48')}
              >
                <option value="">All locations</option>
                {stock.locations.map((place) => (
                  <option key={place.key} value={place.key}>
                    {place.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Type"
                value={kind}
                onChange={(event) => setKind(event.target.value)}
                className={cn(SELECT_CLS, 'w-full py-1.5 text-xs sm:w-48')}
              >
                <option value="">All types</option>
                {stock.kinds.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
              {!out &&
                ONLY.map(([key, label]) => (
                  <Button
                    key={key}
                    size="sm"
                    variant={only === key ? 'secondary' : 'outline'}
                    aria-pressed={only === key}
                    onClick={() => setOnly(only === key ? '' : key)}
                  >
                    {label}
                    <span className="text-subtle tabular-nums">
                      {
                        filterUnits(
                          stock,
                          { query: '', location: '', kind: '', only: key, out },
                          recent,
                        ).length
                      }
                    </span>
                  </Button>
                ))}
              <span className="ml-auto text-xs text-subtle tabular-nums" aria-live="polite">
                {units.length} shown
              </span>
              {filtered && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setLocation('')
                    setKind('')
                    setOnly('')
                    show(view, '')
                  }}
                >
                  Clear filters
                </Button>
              )}
            </div>
          )}
        </div>
        {view === 'history' ? (
          <History
            moves={stock.moves}
            places={places}
            undo={admin ? undo : undefined}
            busy={busy}
          />
        ) : !units.length ? (
          <p className="p-8 text-center text-xs text-subtle">
            {filtered
              ? 'No matching units.'
              : out
                ? 'No units have been taken out.'
                : 'No units in stock.'}
          </p>
        ) : view === 'rack' ? (
          <Rack
            stock={stock}
            units={units}
            places={places}
            selection={selection}
            add={(model) => setPanel({ kind: 'add', model })}
          />
        ) : (
          <>
            <UnitTable
              units={shown}
              places={places}
              selection={selection}
              label={out ? 'Units taken out' : 'Units in stock'}
            />
            {units.length > shown.length && (
              <div className="border-t border-border p-3 text-center">
                <Button size="sm" variant="ghost" onClick={() => setLimit(limit + SHOWN)}>
                  Show more
                </Button>
              </div>
            )}
          </>
        )}
      </section>

      {admin && picked.length > 0 && view !== 'history' && (
        <div
          role="region"
          aria-label="Selected units"
          className="sticky bottom-4 z-20 flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-popover p-3 shadow-lg"
        >
          <div className="mr-auto min-w-0 text-xs" aria-live="polite">
            {picked.length === 1 ? (
              <p>
                <span className="font-mono font-semibold">{picked[0].serial}</span>{' '}
                {[picked[0].model, places.get(picked[0].location)?.name, picked[0].note]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            ) : (
              <p className="font-semibold tabular-nums">{picked.length} units selected</p>
            )}
            {hidden > 0 && <p className="text-subtle">{hidden} hidden by the filters</p>}
            {tooMany && (
              <p className="text-destructive">Select at most {stock.maxBatch} units at a time</p>
            )}
          </div>
          {out ? (
            <Button
              size="sm"
              disabled={tooMany}
              onClick={() => setPanel({ kind: 'return', units: picked })}
            >
              Return to stock
            </Button>
          ) : (
            <>
              {picked.length === 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPanel({ kind: 'edit', units: picked })}
                >
                  Edit
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={tooMany}
                onClick={() => setPanel({ kind: 'move', units: picked })}
              >
                Move
              </Button>
              <Button
                size="sm"
                disabled={tooMany}
                onClick={() => setPanel({ kind: 'out', units: picked })}
              >
                Take out
              </Button>
            </>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Clear selection"
            onClick={() => setSelected(new Set())}
          >
            <IconX />
          </Button>
        </div>
      )}
      <StockPanel panel={panel} stock={stock} change={change} close={() => setPanel(null)} />
    </>
  )
}
