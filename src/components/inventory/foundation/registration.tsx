'use client'
import { useState } from 'react'
import { IconPlus, IconTrash } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { operational } from '@/lib/inventory/foundation/fields'
import type { RegistrationMode } from '@/lib/inventory/foundation/validation'
import type { Registry } from '@/lib/inventory/foundation/registry'
import { AssetFields, SiteField, options } from './asset-fields'

const modes = {
  operational: [
    'Operational device',
    'Register one network identity and link one new or existing asset.',
  ],
  spare: [
    'Spare equipment',
    'Record a spare with its own NET number. No network details are needed.',
  ],
  unidentified: [
    'Unidentified device',
    'Register the network identity now. Assign hardware when it is identified.',
  ],
  stack: [
    'Stack',
    'Register one network identity with numbered members. All members must share a site.',
  ],
} satisfies Record<RegistrationMode, [string, string]>

type Slot = { key: number; member: number; existing: string | null }

function ExistingHardware({
  data,
  slot,
  slots,
  choose,
  stack,
}: {
  data: Registry
  slot: Slot
  slots: Slot[]
  choose: (id: string) => void
  stack: boolean
}) {
  const [search, setSearch] = useState('')
  const selected = data.assets.find((a) => a.id === slot.existing)
  const taken = new Set(slots.map((s) => s.existing))
  const matches = data.assets.filter(
    (a) =>
      !a.managed &&
      !taken.has(a.id) &&
      (stack || !a.stack) &&
      [a.number, a.name, a.serial, a.tag, a.model]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  const label = (a: Registry['assets'][number]) =>
    [a.number, a.name, a.serial || 'Unverified', data.sites.find((s) => s.id === a.site)?.name]
      .filter(Boolean)
      .join(' · ')
  return (
    <div className="space-y-2 sm:col-span-2">
      {!selected && (
        <input
          type="search"
          aria-label="Find hardware"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by NET number, label, serial, tag or model"
          className={INPUT_CLS}
        />
      )}
      <select
        required
        aria-label="Existing asset"
        name={slot.key + '.existing'}
        className={SELECT_CLS}
        value={slot.existing ?? ''}
        onChange={(e) => {
          choose(e.target.value)
          setSearch('')
        }}
      >
        <option value="">
          {selected
            ? 'Choose different hardware'
            : 'Choose an asset (' + matches.length + ' available)'}
        </option>
        {selected && <option value={selected.id}>{label(selected)}</option>}
        {!selected &&
          matches.slice(0, 100).map((a) => (
            <option key={a.id} value={a.id}>
              {label(a)}
            </option>
          ))}
      </select>
      {selected ? (
        <p className="text-xs text-muted-foreground">
          This assignment keeps the current placement and asset lifecycle (
          {selected.status.replaceAll('_', ' ')}).
        </p>
      ) : (
        matches.length > 100 && (
          <p className="text-xs text-muted-foreground">
            Showing the first 100 results. Search to narrow the list.
          </p>
        )
      )}
    </div>
  )
}

export function RegistrationFields({
  data,
  initialMode,
}: {
  data: Registry
  initialMode: RegistrationMode
}) {
  const [mode, setMode] = useState(initialMode)
  const [site, setSite] = useState('')
  const [stackSite, setStackSite] = useState('')
  const [hostname, setHostname] = useState('')
  const [members, setMembers] = useState<Slot[]>([
    { key: 1, member: 1, existing: null },
    { key: 2, member: 2, existing: null },
  ])
  const stack = mode === 'stack'
  const slots = stack ? members : members.slice(0, 1)
  const existingSites = new Set(
    stack
      ? slots.flatMap((slot) => {
          if (!slot.existing) return []
          const id = data.assets.find((a) => a.id === slot.existing)?.site
          return id ? [id] : []
        })
      : [],
  )
  const inherited = existingSites.values().next().value
  const duplicate = data.managed.some(
    (m) => m.status !== 'DECOMMISSIONED' && m.name.toLowerCase() === hostname.trim().toLowerCase(),
  )
  const change = (slot: Slot, patch: Partial<Slot>) =>
    setMembers(members.map((s) => (s.key === slot.key ? { ...s, ...patch } : s)))
  function add() {
    let member = 1
    while (members.some((s) => s.member === member)) member++
    setMembers([
      ...members,
      { key: Math.max(...members.map((s) => s.key)) + 1, member, existing: null },
    ])
  }
  return (
    <>
      <fieldset className="space-y-2">
        <legend className="sr-only">Registration type</legend>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 sm:grid-cols-[auto_auto_auto_auto]">
          {Object.entries(modes).map(([value, [label]]) => (
            <label
              key={value}
              className="relative flex cursor-pointer items-center justify-center rounded-md px-2 py-2 text-center text-xs font-medium text-muted-foreground has-checked:bg-card has-checked:text-primary has-checked:shadow-sm has-focus-visible:ring-2 has-focus-visible:ring-ring"
            >
              <input
                className="sr-only"
                type="radio"
                name="mode"
                value={value}
                checked={mode === value}
                onChange={() => setMode(value as RegistrationMode)}
              />
              {label}
            </label>
          ))}
        </div>
        <p aria-live="polite" className="text-xs text-muted-foreground">
          {modes[mode][1]}
        </p>
      </fieldset>
      {mode === 'spare' ? (
        <div className="grid items-end gap-3 sm:grid-cols-2">
          <AssetFields data={data} prefix="spare." status="SPARE" />
        </div>
      ) : (
        <>
          <fieldset className="grid min-w-0 items-start gap-3 sm:grid-cols-2">
            <legend className="mb-2 font-medium">Network identity</legend>
            <label className="grid gap-1 text-xs">
              Hostname
              <input
                name="name"
                required
                maxLength={128}
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                className={INPUT_CLS}
              />
              {duplicate && (
                <span role="status" className="text-amber-700 dark:text-amber-400">
                  Hostname already in use. Check the management address.
                </span>
              )}
            </label>
            <label className="grid gap-1 text-xs">
              Management IP
              <input className={INPUT_CLS} name="ip" />
            </label>
            <label className="grid gap-1 text-xs">
              Network zone
              <select name="zone" defaultValue="default" className={SELECT_CLS}>
                {data.zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs">
              Platform
              <input className={INPUT_CLS} name="platform" />
            </label>
            <label className="grid gap-1 text-xs">
              Device lifecycle
              <select name="status" defaultValue="ACTIVE" className={SELECT_CLS}>
                {options(operational.filter((s) => s !== 'DECOMMISSIONED'))}
              </select>
            </label>
            {mode === 'unidentified' && (
              <>
                <label className="grid gap-1 text-xs">
                  Arrangement
                  <select className={SELECT_CLS} name="kind">
                    {options(['Standalone', 'Stack'])}
                  </select>
                </label>
                <SiteField data={data} site={site} onChange={setSite} />
              </>
            )}
          </fieldset>
          {stack &&
            (existingSites.size > 1 ? (
              <p role="alert" className="text-destructive">
                Choose hardware from one site. These assets are at different sites.
              </p>
            ) : inherited ? (
              <p className="text-sm">
                Stack site inherited from hardware ·{' '}
                <strong>{data.sites.find((s) => s.id === inherited)?.name}</strong>
              </p>
            ) : (
              slots.some((s) => s.existing === null) && (
                <SiteField data={data} name="stackSite" site={stackSite} onChange={setStackSite} />
              )
            ))}
          {mode !== 'unidentified' &&
            slots.map((slot) => (
              <fieldset key={slot.key} className="min-w-0 space-y-3 border-t pt-3">
                <legend className="sr-only">{stack ? 'Member ' + slot.member : 'Hardware'}</legend>
                <input type="hidden" name="slot" value={slot.key} />
                <div className="flex flex-wrap items-center gap-2">
                  {stack ? (
                    <label className="flex items-center gap-2 font-medium">
                      Member
                      <input
                        type="number"
                        required
                        min={1}
                        max={32}
                        name={'member-' + slot.key}
                        value={slot.member || ''}
                        className={INPUT_CLS + ' max-w-20'}
                        onChange={(e) => change(slot, { member: Number(e.target.value) })}
                      />
                    </label>
                  ) : (
                    <span className="font-medium">Hardware</span>
                  )}
                  <select
                    aria-label="Hardware source"
                    className={SELECT_CLS + ' ml-auto max-w-44'}
                    value={slot.existing === null ? 'new' : 'existing'}
                    onChange={(e) =>
                      change(slot, { existing: e.target.value === 'new' ? null : '' })
                    }
                  >
                    <option value="new">New asset</option>
                    <option value="existing">Existing asset</option>
                  </select>
                  {stack && slots.length > 2 && (
                    <Button
                      type="button"
                      aria-label={'Remove member ' + slot.member}
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => setMembers(members.filter((s) => s.key !== slot.key))}
                    >
                      <IconTrash />
                    </Button>
                  )}
                </div>
                {slot.existing === null ? (
                  <div className="grid min-w-0 items-end gap-3 sm:grid-cols-2">
                    <AssetFields
                      data={data}
                      prefix={slot.key + '.'}
                      status="ACTIVE"
                      sharedSite={stack ? (inherited ?? stackSite) : undefined}
                      placeholder={(hostname || 'Hostname') + (stack ? ' #' + slot.member : '')}
                    />
                  </div>
                ) : (
                  <ExistingHardware
                    data={data}
                    slot={slot}
                    slots={slots}
                    stack={stack}
                    choose={(existing) => change(slot, { existing })}
                  />
                )}
              </fieldset>
            ))}
          {stack && (
            <Button type="button" variant="outline" disabled={members.length >= 32} onClick={add}>
              <IconPlus />
              Add member
            </Button>
          )}
        </>
      )}
    </>
  )
}
