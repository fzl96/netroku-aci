'use client'

import { useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react'
import { IconAlertTriangle, IconCamera, IconPlus } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { readWarehouseLabel } from '@/lib/inventory/warehouse/actions'
import { readLabelLocally } from '@/lib/inventory/warehouse/label'
import type { StockChange } from '@/lib/inventory/warehouse/change'
import {
  DISPOSED,
  OUT_REASONS,
  parseSerials,
  similarUnits,
  type OutReason,
  type StockLocation,
  type StockUnit,
  type WarehouseStock,
} from '@/lib/inventory/warehouse/stock'
import { INPUT_CLS, LABEL_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { cn } from '@/lib/utils'
import { LocationTag } from './stock-views'

export type Panel =
  | { kind: 'add'; model: string }
  | { kind: 'out' | 'move' | 'return' | 'edit'; units: StockUnit[] }
  | { kind: 'locations' }

/** Returns the reason a change was refused, or nothing when it was saved. */
export type Change = (change: StockChange) => Promise<string | undefined>

const TITLES: Record<Panel['kind'], [string, string]> = {
  add: ['Add units', 'One model at a time. The units are added to the stock sheet.'],
  out: ['Take units out', 'The units leave the stock and stay in the history.'],
  move: ['Move units', 'Choose the new storage location.'],
  return: ['Return units to stock', 'Choose where the units are stored now.'],
  edit: ['Edit unit', 'Correct the serial number, model, location or note.'],
  locations: ['Storage locations', 'A location can be removed when it holds no units.'],
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string
  htmlFor: string
  children: ReactNode
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className={LABEL_CLS}>
        {label}
      </label>
      {children}
    </div>
  )
}

function Locations({ options, value }: { options: StockLocation[]; value?: string }) {
  return (
    <fieldset>
      <legend className={LABEL_CLS}>Location</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((location) => (
          <label
            key={location.key}
            className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-border px-3 text-xs has-checked:border-primary has-checked:ring-1 has-checked:ring-primary"
          >
            <input
              type="radio"
              name="location"
              value={location.key}
              defaultChecked={location.key === value}
              required
            />
            <LocationTag location={location} />
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Warnings({ lines }: { lines: string[] }) {
  if (!lines.length) return null
  return (
    <ul className="mt-2 space-y-1 text-xs text-[var(--warning-text)]">
      {lines.slice(0, 8).map((line) => (
        <li key={line} className="flex gap-1.5">
          <IconAlertTriangle size={14} className="shrink-0" />
          {line}
        </li>
      ))}
      {lines.length > 8 && <li>and {lines.length - 8} more</li>}
    </ul>
  )
}

/** A smaller JPEG, so that a phone photo fits in one request. */
async function shrink(file: File) {
  const image = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  let data = ''
  for (const side of [1600, 1100, 800]) {
    const scale = Math.min(1, side / Math.max(image.width, image.height))
    canvas.width = Math.round(image.width * scale)
    canvas.height = Math.round(image.height * scale)
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    data = canvas.toDataURL('image/jpeg', 0.82)
    if (data.length < 900_000) break
  }
  image.close()
  return data
}

function LabelPhoto({
  models: known,
  found,
}: {
  models: string[]
  found: (serials: string[], models: string[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState('')
  const [busy, start] = useTransition()
  function read(file: File) {
    start(async () => {
      const local = await readLabelLocally(file, known, setMessage).catch(() => null)
      if (local?.serials.length) {
        found(local.serials, local.models)
        return setMessage(
          `${local.serials.length} read. Compare them with the label before you save.`,
        )
      }
      setMessage('Reading the label with AI…')
      const photo = await shrink(file).catch(() => '')
      if (!photo) return setMessage('This photo cannot be opened. Use a JPEG or PNG photo.')
      const result = await readWarehouseLabel(photo).catch(() => null)
      if (!result?.success) return setMessage(result?.error ?? 'The photo could not be sent.')
      const serials = result.data.map(({ serial }) => serial).filter(Boolean)
      if (!serials.length)
        return setMessage('No serial number found. Take the photo closer to the label.')
      found(serials, [...new Set(result.data.map(({ model }) => model).filter(Boolean))])
      setMessage(`${serials.length} read. Compare them with the label before you save.`)
    })
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-subtle">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="text-foreground"
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        <IconCamera />
        Photo of label
      </Button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) read(file)
        }}
      />
      <span role="status">
        {message || 'Your browser reads the label. AI only tries when it cannot.'}
      </span>
    </div>
  )
}

function UnitForm({
  panel,
  stock,
  change,
  close,
}: {
  panel: Exclude<Panel, { kind: 'locations' }>
  stock: WarehouseStock
  change: Change
  close: () => void
}) {
  const units = panel.kind === 'add' ? [] : panel.units
  const unit = panel.kind === 'edit' ? units[0] : undefined
  const [model, setModel] = useState(panel.kind === 'add' ? panel.model : (unit?.model ?? ''))
  const [serials, setSerials] = useState(unit?.serial ?? '')
  const [reason, setReason] = useState<OutReason | ''>('')
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const entered = parseSerials(serials)
  const inStock = stock.units.filter((item) => item.inStock)
  // Typed serials that are taken out along with the selected units.
  const typed = panel.kind === 'out' ? entered.serials : []
  const matches = typed.map((serial) => inStock.filter((item) => item.serial === serial))
  const unknown = typed.filter((_, i) => !matches[i].length)
  const twice = typed.filter((_, i) => matches[i].length > 1)
  const leaving = new Set([...units.map(({ id }) => id), ...matches.flatMap((m) => m[0]?.id ?? [])])
  const listed = stock.locations.filter((location) => location.listed)
  const warnings =
    panel.kind === 'out'
      ? [
          ...unknown.map((serial) => `${serial} is not in stock`),
          ...twice.map(
            (serial) => `${serial} is recorded twice. Select the right unit in the rack`,
          ),
        ]
      : panel.kind === 'add' || panel.kind === 'edit'
        ? [
            ...entered.invalid.map((serial) => `${serial} is not a valid serial number`),
            ...similarUnits(stock.units, entered.serials, unit?.id).map((item) =>
              entered.serials.includes(item.serial)
                ? `${item.serial} is already in stock as ${item.model}. You can still save it`
                : `Looks like ${item.serial}, which is already in stock`,
            ),
          ]
        : []
  const count = panel.kind === 'add' ? entered.serials.length : leaving.size
  const action = {
    add: `Add ${count || ''} ${count === 1 ? 'unit' : 'units'}`,
    out: `Take out ${count || ''} ${count === 1 ? 'unit' : 'units'}`,
    move: `Move ${count} ${count === 1 ? 'unit' : 'units'}`,
    return: `Return ${count} ${count === 1 ? 'unit' : 'units'}`,
    edit: 'Save changes',
  }[panel.kind].replace(/\s+/g, ' ')

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const loc = String(form.get('location') ?? '')
    const note = String(form.get('note') ?? '')
    const ids = units.map(({ id }) => id)
    if (entered.invalid.length || unknown.length || twice.length)
      return setError('Correct the serial numbers first.')
    if (panel.kind === 'out' && !leaving.size)
      return setError('Select units in the rack or enter their serial numbers.')
    let body: StockChange
    if (panel.kind === 'add') body = { action: 'add', model, sns: entered.serials, loc, note }
    else if (panel.kind === 'out')
      body = {
        action: 'out',
        ids: [...leaving],
        reason: reason as OutReason,
        dest: String(form.get('destination') ?? ''),
        note,
      }
    else if (panel.kind === 'edit')
      body = { action: 'edit', id: unit!.id, sn: serials, model, loc, note }
    else body = { action: panel.kind, ids, loc, note }
    setError('')
    start(async () => {
      const refused = await change(body)
      if (refused) setError(refused)
      else close()
    })
  }

  return (
    <form onSubmit={submit} className="space-y-5 overflow-y-auto px-4 pb-6">
      {units.length > 0 && !unit && (
        <p className="rounded-lg bg-muted p-3 font-mono text-xs break-words">
          {units
            .slice(0, 12)
            .map(({ serial }) => serial)
            .join('  ')}
          {units.length > 12 && `  +${units.length - 12}`}
        </p>
      )}
      {unit && <Warnings lines={unit.flags.map(({ text }) => text)} />}
      {(panel.kind === 'add' || unit) && (
        <Field label="Model" htmlFor="stock-model">
          {unit ? (
            <select
              id="stock-model"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              className={SELECT_CLS}
            >
              {stock.models.map(({ name }) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          ) : (
            <>
              <input
                id="stock-model"
                list="stock-models"
                required
                maxLength={60}
                autoComplete="off"
                spellCheck={false}
                placeholder="C9300-48T-A"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                className={INPUT_CLS}
              />
              <datalist id="stock-models">
                {stock.models.map(({ name, kind }) => (
                  <option key={name} value={name}>
                    {kind}
                  </option>
                ))}
              </datalist>
            </>
          )}
        </Field>
      )}
      {(panel.kind === 'add' || panel.kind === 'out' || unit) && (
        <Field
          label={
            unit
              ? 'Serial number'
              : units.length
                ? 'Other serial numbers (optional)'
                : 'Serial numbers'
          }
          htmlFor="stock-serials"
        >
          {unit ? (
            <input
              id="stock-serials"
              required
              autoComplete="off"
              spellCheck={false}
              value={serials}
              onChange={(event) => setSerials(event.target.value)}
              className={cn(INPUT_CLS, 'font-mono')}
            />
          ) : (
            <textarea
              id="stock-serials"
              rows={units.length ? 2 : 5}
              required={!units.length}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder={'ABC1234A1B2\nABC1234A1B3'}
              value={serials}
              onChange={(event) => setSerials(event.target.value)}
              className={cn(INPUT_CLS, 'font-mono')}
            />
          )}
          {!unit && (
            <p className="mt-1.5 text-xs text-subtle">
              {entered.serials.length
                ? `${entered.serials.length} read`
                : 'One per line. Paste from a spreadsheet or use a barcode scanner.'}
            </p>
          )}
          {panel.kind === 'add' && (
            <LabelPhoto
              models={stock.models.map(({ name }) => name)}
              found={(serials, models) => {
                setSerials((text) =>
                  [...new Set([...parseSerials(text).serials, ...serials])].join('\n'),
                )
                if (models.length === 1) setModel((current) => current || models[0])
              }}
            />
          )}
          <Warnings lines={warnings} />
        </Field>
      )}
      {panel.kind === 'out' ? (
        <>
          <Field label="Reason" htmlFor="stock-reason">
            <select
              id="stock-reason"
              required
              value={reason}
              onChange={(event) => setReason(event.target.value as OutReason)}
              className={SELECT_CLS}
            >
              <option value="">Choose a reason</option>
              {Object.entries(OUT_REASONS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={
              reason === DISPOSED
                ? 'Destination or recipient (optional)'
                : 'Destination or recipient'
            }
            htmlFor="stock-destination"
          >
            <input
              id="stock-destination"
              name="destination"
              required={reason !== DISPOSED}
              maxLength={80}
              autoComplete="off"
              className={INPUT_CLS}
            />
          </Field>
        </>
      ) : (
        <Locations options={listed} value={unit?.location} />
      )}
      <Field label="Note (optional)" htmlFor="stock-note">
        <textarea
          id="stock-note"
          name="note"
          rows={2}
          maxLength={300}
          defaultValue={unit?.note}
          className={INPUT_CLS}
        />
      </Field>
      <p role="alert" className="text-xs text-destructive">
        {error}
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button disabled={busy}>{busy ? 'Saving…' : action}</Button>
      </div>
    </form>
  )
}

function LocationForm({ stock, change }: { stock: WarehouseStock; change: Change }) {
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const run = (body: StockChange, done?: () => void) =>
    start(async () => {
      const refused = await change(body)
      setError(refused ?? '')
      if (!refused) done?.()
    })
  return (
    <div className="space-y-5 overflow-y-auto px-4 pb-6">
      <ul className="divide-y divide-border rounded-lg border border-border text-xs">
        {stock.locations
          .filter((location) => location.listed)
          .map((location) => {
            const count = stock.units.filter(
              (unit) => unit.inStock && unit.location === location.key,
            ).length
            return (
              <li key={location.key} className="flex min-h-11 items-center gap-3 px-3">
                <LocationTag location={location} />
                <span className="ml-auto text-subtle tabular-nums">{count} units</span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || count > 0}
                  aria-label={`Remove ${location.name}`}
                  onClick={() => run({ action: 'delloc', key: location.key })}
                >
                  Remove
                </Button>
              </li>
            )
          })}
      </ul>
      <form
        className="grid grid-cols-[1fr_6rem] items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          const form = event.currentTarget
          const values = new FormData(form)
          run(
            {
              action: 'addloc',
              name: String(values.get('name')),
              code: String(values.get('code')),
            },
            () => form.reset(),
          )
        }}
      >
        <Field label="New location" htmlFor="location-name">
          <input
            id="location-name"
            name="name"
            required
            minLength={2}
            maxLength={40}
            autoComplete="off"
            className={INPUT_CLS}
          />
        </Field>
        <Field label="Code" htmlFor="location-code">
          <input
            id="location-code"
            name="code"
            maxLength={4}
            autoComplete="off"
            placeholder="Auto"
            className={INPUT_CLS}
          />
        </Field>
        <Button className="col-span-2" disabled={busy}>
          <IconPlus />
          {busy ? 'Saving…' : 'Add location'}
        </Button>
      </form>
      <p role="alert" className="text-xs text-destructive">
        {error}
      </p>
    </div>
  )
}

export function StockPanel({
  panel,
  stock,
  change,
  close,
}: {
  panel: Panel | null
  stock: WarehouseStock
  change: Change
  close: () => void
}) {
  const [title, description] = panel ? TITLES[panel.kind] : ['', '']
  return (
    <Sheet open={!!panel} onOpenChange={(open) => !open && close()}>
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        {panel?.kind === 'locations' ? (
          <LocationForm stock={stock} change={change} />
        ) : (
          panel && <UnitForm panel={panel} stock={stock} change={change} close={close} />
        )}
      </SheetContent>
    </Sheet>
  )
}
