'use client'
import { useState } from 'react'
import type { Asset, Registry, Model } from '@/lib/inventory/foundation/registry'
import { kinds, lifecycle } from '@/lib/inventory/foundation/fields'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'

export const options = (v: readonly string[]) =>
  v.map((x) => (
    <option key={x} value={x}>
      {x.replaceAll('_', ' ')}
    </option>
  ))

export function SiteField({
  data,
  site,
  onChange,
  name = 'site',
  required = false,
}: {
  data: Registry
  site: string
  onChange: (v: string) => void
  name?: string
  required?: boolean
}) {
  return (
    <label className="grid gap-1 text-xs">
      Site
      <select
        className={SELECT_CLS}
        name={name}
        value={site}
        required={required}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Choose site</option>
        {data.sites.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} {s.code}
          </option>
        ))}
      </select>
    </label>
  )
}

export function ModelFields({
  data,
  asset,
  entry,
  prefix = '',
  defaultKind = kinds[0],
  catalog = false,
}: {
  data: Registry
  asset?: Asset
  entry?: Model
  prefix?: string
  defaultKind?: string
  catalog?: boolean
}) {
  const values = entry ?? asset
  const [kind, setKind] = useState(values?.kind ?? defaultKind)
  const [model, setModel] = useState(String(values?.model ?? ''))
  const [vendor, setVendor] = useState(String(values?.vendor ?? ''))
  const [height, setHeight] = useState(String(values?.height ?? 1))
  return (
    <>
      {!catalog && !asset?.source && data.catalog.length > 0 && (
        <label className="grid gap-1 text-xs sm:col-span-2">
          Use catalog defaults
          <select
            className={SELECT_CLS}
            defaultValue=""
            onChange={(e) => {
              const m = data.catalog.find((m) => m.id === e.target.value)
              if (m) {
                setModel(m.model)
                setVendor(m.vendor)
                setHeight(String(m.height))
                setKind(m.kind)
              }
            }}
          >
            <option value="">Select a model or enter details below</option>
            {data.catalog.map((m) => (
              <option value={m.id} key={m.id}>
                {m.vendor} {m.model} {m.aliases.join(', ')}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="grid gap-1 text-xs">
        Equipment type
        <select
          name={prefix + 'kind'}
          className={SELECT_CLS}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          {options(asset?.kind === 'Unclassified' ? ['Unclassified', ...kinds] : kinds)}
        </select>
      </label>
      <label className="grid gap-1 text-xs">
        Vendor
        <input
          required
          className={INPUT_CLS}
          name={prefix + 'vendor'}
          value={vendor}
          onChange={(e) => setVendor(e.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs">
        Model
        <input
          required={catalog}
          className={INPUT_CLS}
          name={prefix + 'model'}
          value={model}
          readOnly={!!asset?.source}
          onChange={(e) => setModel(e.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs">
        Height (U)
        <input
          required
          type="number"
          min="1"
          max="60"
          name={prefix + 'height'}
          className={INPUT_CLS}
          value={height}
          onChange={(e) => setHeight(e.target.value)}
        />
      </label>
    </>
  )
}

export function AssetFields({
  data,
  asset,
  prefix = '',
  status = 'IN_STOCK',
  defaultKind,
  placeholder,
  sharedSite,
}: {
  data: Registry
  asset?: Asset
  prefix?: string
  status?: 'IN_STOCK' | 'SPARE' | 'ACTIVE'
  defaultKind?: string
  placeholder?: string
  sharedSite?: string
}) {
  const [localSite, setSite] = useState(asset?.site ?? '')
  const site = sharedSite ?? localSite
  const field = (name: 'name' | 'serial' | 'tag' | 'location', label: string) => (
    <label className="grid gap-1 text-xs">
      {label}
      <input
        name={prefix + name}
        className={INPUT_CLS}
        defaultValue={asset?.[name] ?? ''}
        placeholder={name === 'name' ? placeholder : undefined}
        readOnly={(name === 'serial' && !!asset?.serial) || (name === 'name' && !!asset?.source)}
      />
    </label>
  )
  return (
    <>
      {field('name', 'Asset label')}
      {status === 'SPARE' ? (
        <p className="self-center text-sm">Lifecycle · Spare</p>
      ) : (
        <label className="grid gap-1 text-xs">
          Asset lifecycle
          <select
            name={prefix + 'status'}
            className={SELECT_CLS}
            defaultValue={asset?.status ?? status}
          >
            {options(lifecycle)}
          </select>
        </label>
      )}
      <ModelFields data={data} asset={asset} prefix={prefix} defaultKind={defaultKind} />
      {field('serial', 'Serial number')}
      {field('tag', 'Asset tag')}
      {sharedSite === undefined ? (
        <SiteField data={data} name={prefix + 'site'} site={site} onChange={setSite} />
      ) : (
        <input type="hidden" name={prefix + 'site'} value={site} />
      )}
      {field('location', 'Location detail')}
      <RackFields key={site} site={site} prefix={prefix} data={data} asset={asset} />
      <label className="grid gap-1 text-xs sm:col-span-2">
        Notes
        <textarea
          name={prefix + 'notes'}
          className={INPUT_CLS}
          defaultValue={String(asset?.notes ?? '')}
        />
      </label>
    </>
  )
}

function RackFields({
  site,
  prefix,
  data,
  asset,
}: {
  site: string
  prefix: string
  data: Registry
  asset?: Asset
}) {
  const [rack, setRack] = useState(asset?.site === site ? (asset.rack ?? '') : '')
  return (
    <>
      <label className="grid gap-1 text-xs">
        Rack
        <select
          className={SELECT_CLS}
          name={prefix + 'rack'}
          value={rack}
          onChange={(e) => setRack(e.target.value)}
        >
          <option value="">Unplaced</option>
          {data.racks
            .filter((r) => r.site === site)
            .map((r) => (
              <option value={r.id} key={r.id}>
                {r.name}
              </option>
            ))}
        </select>
      </label>
      {rack && (
        <label key={rack} className="grid gap-1 text-xs">
          Position (U)
          <input
            className={INPUT_CLS}
            type="number"
            min="1"
            name={prefix + 'position'}
            defaultValue={rack === asset?.rack ? String(asset?.position ?? '') : ''}
          />
        </label>
      )}
    </>
  )
}
