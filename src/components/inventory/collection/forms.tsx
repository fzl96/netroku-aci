import { createContext, useContext, type ReactNode, type ComponentProps } from 'react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import type { Service, State } from '@/lib/inventory/collection/model'
import type { Decision } from '@/lib/inventory/collection/resolve'

export type Plan = {
  data: State
  rows: Decision[]
  device: string
  service: Service
  token: string
}
export const tabs = [
  'Enrollment',
  'Groups',
  'Credentials',
  'Policies',
  'Zones & workers',
  'Maintenance',
] as const
export type Tab = (typeof tabs)[number]
export type Review = { title: string; change: unknown; lines?: string[]; done?: () => void }
export const Context = createContext<
  (Plan & { go: (tab: Tab, id?: string) => void; review: (request: Review) => void }) | null
>(null)
export function usePlan() {
  return useContext(Context)!
}
export const value = (f: FormData, k: string) => String(f.get(k) ?? '')
export const pick = (items: { id: string; name: string }[], id?: string | null) =>
  items.find((i) => i.id === id)?.name
export function EditForm({
  title,
  submit,
  children,
  label = 'Review change',
}: {
  title: string
  submit: (form: FormData) => void
  children: ReactNode
  label?: string
}) {
  return (
    <form
      autoComplete="off"
      className="grid items-end gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2 xl:grid-cols-3"
      onSubmit={(e) => {
        e.preventDefault()
        submit(new FormData(e.currentTarget))
      }}
    >
      <h2 className="col-span-full font-semibold">{title}</h2>
      {children}
      <div className="col-span-full flex justify-end">
        <Button>{label}</Button>
      </div>
    </form>
  )
}
export function Field({ label, ...props }: ComponentProps<'input'> & { label: string }) {
  return (
    <label className="grid min-w-0 gap-1 text-xs">
      {label}
      <input required className={INPUT_CLS} {...props} />
    </label>
  )
}
export function Select({
  label,
  items,
  empty,
  ...props
}: ComponentProps<'select'> & {
  label: string
  items: readonly (string | { id: string; name: string })[]
  empty?: string
}) {
  return (
    <label className="grid min-w-0 gap-1 text-xs">
      {label}
      <select className={SELECT_CLS} required={!empty} {...props}>
        {empty && <option value="">{empty}</option>}
        {items.map((item) =>
          typeof item === 'string' ? (
            <option key={item}>{item}</option>
          ) : (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ),
        )}
      </select>
    </label>
  )
}
export function DeviceSelect(props: Omit<ComponentProps<typeof Select>, 'items' | 'label'>) {
  const { data, device } = usePlan()
  return (
    <Select
      label="Managed device"
      name="managed"
      items={data.devices.map((d) => ({
        id: d.id,
        name: d.name + ' · ' + (d.ip ?? 'No address') + ' · ' + pick(data.zones, d.zone),
      }))}
      defaultValue={device}
      {...props}
    />
  )
}
export function Target({
  scope,
  setScope,
  managed,
  fleet,
  allowDefault = false,
}: {
  scope: string
  setScope: (v: string) => void
  managed?: string | null
  fleet?: string | null
  allowDefault?: boolean
}) {
  const { data, device } = usePlan()
  return (
    <>
      <Select
        label="Applies to"
        items={allowDefault ? ['Device', 'Group', 'Default'] : ['Device', 'Group']}
        value={scope}
        onChange={(e) => setScope(e.target.value)}
      />
      {scope === 'Device' ? (
        <DeviceSelect defaultValue={managed || device} />
      ) : scope === 'Group' ? (
        <Select label="Group" name="fleet" defaultValue={fleet ?? ''} items={data.fleets} />
      ) : null}
    </>
  )
}
export function Records({
  items,
  edit,
  entity,
  empty,
}: {
  items: { id: string; name: string; detail: string; actions?: ReactNode }[]
  edit?: (id: string) => void
  entity: string
  empty: string
}) {
  const { review } = usePlan()
  if (!items.length) return <p className="text-subtle">{empty}</p>
  return (
    <ul className="divide-y">
      {items.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-2 py-3">
          <div className="mr-auto min-w-0 break-words">
            <strong>{r.name}</strong>
            <p className="text-xs text-subtle">{r.detail}</p>
          </div>
          {r.actions}
          {edit && (
            <Button size="sm" variant="outline" onClick={() => edit(r.id)}>
              Edit
            </Button>
          )}
          {r.id !== 'local' && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                review({
                  title: 'Remove ' + r.name + '?',
                  change: { action: 'remove', entity, id: r.id },
                  lines: [
                    r.detail,
                    'Services that lose an approved policy or credential stop receiving new jobs.',
                  ],
                })
              }
            >
              Remove
            </Button>
          )}
        </li>
      ))}
    </ul>
  )
}
