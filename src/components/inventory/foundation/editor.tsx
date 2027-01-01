'use client'
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import type { Registry, Managed } from '@/lib/inventory/foundation/registry'
import { kinds, lifecycle, operational, type Entity } from '@/lib/inventory/foundation/fields'
import { commitInventory } from '@/lib/inventory/foundation/actions'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

type Edit = Entity | 'type' | 'move' | 'adopt' | 'import'
const titles = {
  assets: 'physical asset',
  sites: 'site',
  catalog: 'hardware model',
  managed: 'managed device',
  type: 'site type',
  move: 'Move assets',
  adopt: 'Confirm migration',
  import: 'Import CSV',
}
export function Editor({
  data,
  entity,
  id,
  close,
  ids,
  proposal,
  rows,
  children,
}: {
  data: Registry
  entity: Edit
  id?: string
  close: () => void
  ids?: string[]
  proposal?: string
  rows?: unknown[]
  children?: ReactNode
}) {
  const router = useRouter()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const current =
    entity === 'assets' || entity === 'managed' || entity === 'sites' || entity === 'catalog'
      ? data[entity].find((r) => r.id === id)
      : undefined
  const values: Record<string, unknown> = { ...current }
  const [site, setSite] = useState(String(values.site ?? ''))
  const [rack, setRack] = useState(String(values.rack ?? ''))
  const [kind, setKind] = useState(
    String(values.kind ?? (entity === 'managed' ? 'Standalone' : kinds[0])),
  )
  const [members, setMembers] = useState<Managed['members']>(
    entity === 'managed' ? ((current as Managed | undefined)?.members ?? []) : [],
  )
  const [lookup, look] = useState('')
  const [hostname, setHostname] = useState(String(values.name ?? ''))
  const duplicate =
    entity === 'managed' &&
    data.managed.some(
      (m) =>
        m.id !== id &&
        m.status !== 'DECOMMISSIONED' &&
        m.name.toLowerCase() === hostname.trim().toLowerCase(),
    )
  const [status, setStatus] = useState(
    String(values.status ?? (entity === 'managed' ? 'PLANNED' : 'IN_STOCK')),
  )
  const [model, setModel] = useState(String(values.model ?? ''))
  const [vendor, setVendor] = useState(String(values.vendor ?? ''))
  const [height, setHeight] = useState(String(values.height ?? 1))
  const field = (name: string, label: string, type = 'text', required = false) => (
    <label className="grid gap-1 text-xs">
      {label}
      <input
        name={name}
        type={type}
        required={required}
        step={type === 'number' ? 'any' : undefined}
        className={INPUT_CLS}
        readOnly={
          entity === 'assets' &&
          ((name === 'serial' && !!values.serial) || (name === 'name' && !!values.source))
        }
        defaultValue={String(values[name] ?? '')}
      />
    </label>
  )
  const options = (v: readonly string[]) =>
    v.map((x) => (
      <option key={x} value={x}>
        {x.replaceAll('_', ' ')}
      </option>
    ))
  const location = (
    <label className="grid gap-1 text-xs">
      Site
      <select
        className={SELECT_CLS}
        name="site"
        value={site}
        required={entity === 'move'}
        onChange={(e) => {
          setSite(e.target.value)
          setRack('')
        }}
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
  const statuses = (
    <label className="grid gap-1 text-xs">
      Lifecycle
      <select
        className={SELECT_CLS}
        name="status"
        value={status}
        onChange={(e) => setStatus(e.target.value)}
      >
        {options(entity === 'managed' ? operational : lifecycle)}
      </select>
    </label>
  )
  const catalogFields = (
    <>
      <label className="grid gap-1 text-xs">
        Equipment type
        <select
          name="kind"
          className={SELECT_CLS}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          {options(values.kind === 'Unclassified' ? ['Unclassified', ...kinds] : kinds)}
        </select>
      </label>
      <label className="grid gap-1 text-xs">
        Vendor
        <input
          required
          className={INPUT_CLS}
          name="vendor"
          value={vendor}
          onChange={(e) => setVendor(e.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs">
        Model
        <input
          required={entity === 'catalog'}
          className={INPUT_CLS}
          name="model"
          value={model}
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
          name="height"
          className={INPUT_CLS}
          value={height}
          onChange={(e) => setHeight(e.target.value)}
        />
      </label>
    </>
  )
  const selectedAssets = new Map(data.assets.map((a) => [a.id, a]))
  const available = data.assets.filter(
    (a) =>
      (!a.managed || a.managed === id) &&
      !members.some((m) => m.asset === a.id) &&
      [a.number, a.name, a.serial, a.tag].join(' ').toLowerCase().includes(lookup.toLowerCase()),
  )
  const ending = entity === 'managed' && status === 'DECOMMISSIONED'
  async function submit(form: HTMLFormElement) {
    const fields = new FormData(form)
    const { reason, ticket, ...body } = Object.fromEntries(fields)
    const number = (k: string) => (body[k] ? Number(body[k]) : null)
    let change: unknown = { entity, ...body, id: current?.id, updated: values.updated }
    switch (entity) {
      case 'assets':
        change = { ...(change as object), position: rack ? number('position') : null }
        break
      case 'managed':
        change = { ...(change as object), ip: body.ip || null, members }
        break
      case 'sites':
        change = {
          ...(change as object),
          latitude: number('latitude'),
          longitude: number('longitude'),
        }
        break
      case 'catalog':
        change = {
          ...(change as object),
          aliases: String(body.aliases)
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean),
          stackable: fields.has('stackable'),
        }
        break
      case 'move':
        change = { entity, ids, site, location: body.location, status: body.status || undefined }
        break
      case 'adopt':
        change = { entity, token: proposal }
        break
      case 'import':
        change = { entity, rows }
        break
    }
    wait(true)
    fail('')
    try {
      const res = await commitInventory({ change, reason, ticket })
      if (!res.ok) {
        fail(res.message)
        return
      }
      toast.success(res.count === 1 ? 'Record saved' : res.count + ' records saved')
      close()
      router.refresh()
    } catch {
      fail('Save failed. Check your session and refresh the page.')
    } finally {
      wait(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {['adopt', 'move', 'import'].includes(entity)
              ? titles[entity]
              : (id ? 'Edit ' : 'Add ') + titles[entity]}
          </DialogTitle>
          <DialogDescription>
            {entity === 'managed'
              ? 'This records identity and hardware. Existing collection jobs are unchanged.'
              : entity === 'assets'
                ? 'Only the equipment type, vendor, lifecycle and height are required. Leave unknown serials blank.'
                : entity === 'move'
                  ? 'The selected assets will leave their current racks. Confirm the destination.'
                  : 'Review the details before saving.'}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault()
            void submit(e.currentTarget)
          }}
        >
          {children}
          <div className="grid items-end gap-4 sm:grid-cols-2">
            {entity === 'assets' && (
              <>
                {field('name', 'Asset label')}
                {statuses}
                {data.catalog.length > 0 && (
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
                {catalogFields}
                {field('serial', 'Serial number')}
                {field('tag', 'Asset tag')}
                {location}
                {field('location', 'Location detail')}
                <label className="grid gap-1 text-xs">
                  Rack
                  <select
                    className={SELECT_CLS}
                    name="rack"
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
                      name="position"
                      defaultValue={rack === values.rack ? String(values.position ?? '') : ''}
                    />
                  </label>
                )}
                <label className="grid gap-1 text-xs sm:col-span-2">
                  Notes
                  <textarea
                    name="notes"
                    className={INPUT_CLS}
                    defaultValue={String(values.notes ?? '')}
                  />
                </label>
              </>
            )}
            {entity === 'type' && field('name', 'Type name', 'text', true)}
            {entity === 'move' && (
              <>
                {location}
                {field('location', 'Location detail')}
                <label className="grid gap-1 text-xs">
                  Lifecycle
                  <select className={SELECT_CLS} name="status">
                    <option value="">Keep each current status</option>
                    {options(lifecycle)}
                  </select>
                </label>
              </>
            )}
            {entity === 'sites' && (
              <>
                {field('name', 'Site name', 'text', true)}
                <label className="grid gap-1 text-xs">
                  Site type
                  <select
                    name="classification"
                    defaultValue={String(values.classification ?? 'Other')}
                    className={SELECT_CLS}
                  >
                    {options(data.types)}
                  </select>
                </label>
                {field('code', 'Site code')}
                {field('region', 'Region')}
                {field('city', 'City')}
                {field('address', 'Address')}
                {field('latitude', 'Latitude', 'number')}
                {field('longitude', 'Longitude', 'number')}
              </>
            )}
            {entity === 'catalog' && (
              <>
                {catalogFields}
                {field('family', 'Product family')}
                {field('aliases', 'Aliases, separated by commas')}
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="stackable" defaultChecked={!!values.stackable} />{' '}
                  Stack capable
                </label>
              </>
            )}
            {entity === 'managed' && (
              <>
                <label className="grid gap-1 text-xs">
                  Hostname
                  <input
                    name="name"
                    required
                    className={INPUT_CLS}
                    value={hostname}
                    onChange={(e) => setHostname(e.target.value)}
                  />
                  {duplicate && (
                    <span role="status" className="text-amber-700 dark:text-amber-400">
                      Another device uses this hostname. Check the management address.
                    </span>
                  )}
                </label>
                <label className="grid gap-1 text-xs">
                  Arrangement
                  <select
                    className={SELECT_CLS}
                    value={kind}
                    name="kind"
                    onChange={(e) => {
                      setKind(e.target.value)
                      if (e.target.value === 'Standalone' && members.length === 1)
                        setMembers([{ ...members[0], member: 1 }])
                    }}
                  >
                    {options(['Standalone', 'Stack'])}
                  </select>
                </label>
                {field('ip', 'Management IP · Default zone')}
                {field('platform', 'Platform')}
                {statuses}
                {!members.length ? (
                  location
                ) : (
                  <p className="text-xs text-subtle">Site inherited from assigned hardware</p>
                )}
                {ending ? (
                  <p className="text-sm text-destructive sm:col-span-2">
                    This closes all assignments and releases the address. Confirm that existing
                    collection jobs are stopped. Physical assets keep their current location and
                    lifecycle.
                  </p>
                ) : (
                  <div className="space-y-2 border-t pt-3 sm:col-span-2">
                    <h3 className="font-medium">Hardware assignments</h3>
                    {members.map((m) => {
                      const a = selectedAssets.get(m.asset)
                      return (
                        <div key={m.asset} className="flex items-center gap-3 text-xs">
                          {kind === 'Stack' && (
                            <input
                              type="number"
                              className={INPUT_CLS + ' max-w-20'}
                              aria-label="Member number"
                              min="1"
                              max="32"
                              value={m.member}
                              onChange={(e) =>
                                setMembers(
                                  members.map((v) =>
                                    v === m ? { ...v, member: Number(e.target.value) } : v,
                                  ),
                                )
                              }
                            />
                          )}
                          <span className="flex-1">
                            {a?.number} · {a?.name} · {a?.serial || 'Unverified'}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setMembers(members.filter((v) => v !== m))}
                          >
                            Detach
                          </Button>
                        </div>
                      )
                    })}
                    {(members.length === 0 || kind === 'Stack') && (
                      <>
                        <input
                          type="search"
                          className={INPUT_CLS}
                          value={lookup}
                          onChange={(e) => look(e.target.value)}
                          placeholder="Find hardware by label, asset number or serial"
                          aria-label="Find hardware"
                        />
                        <select
                          className={SELECT_CLS}
                          aria-label="Assign hardware"
                          value=""
                          onChange={(e) => {
                            if (!e.target.value) return
                            let member = 1
                            while (members.some((m) => m.member === member)) member++
                            setMembers([...members, { asset: e.target.value, member }])
                            look('')
                          }}
                        >
                          <option value="">Assign hardware ({available.length} available)</option>
                          {available.slice(0, 100).map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.number} · {a.name} · {a.serial ?? 'Unverified'}
                            </option>
                          ))}
                        </select>
                        <p className="text-xs text-subtle">
                          Leave empty to register an unmapped device.
                          {available.length > 100 && ' Search to narrow the first 100 results.'}
                        </p>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="grid gap-3 border-t pt-4 sm:grid-cols-2">
            {field('reason', 'Reason (optional)')}
            {field('ticket', 'Change ticket (optional)')}
          </div>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button disabled={busy}>
              {busy
                ? 'Saving…'
                : entity === 'adopt'
                  ? 'Create managed devices'
                  : ending
                    ? 'Decommission'
                    : entity === 'move'
                      ? 'Move ' + ids?.length + ' assets'
                      : entity === 'import'
                        ? 'Import ' + rows?.length + ' rows'
                        : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
