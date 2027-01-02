'use client'
import Link from 'next/link'
import { useState, type ReactNode } from 'react'
import { Migration } from './migration'
import { Matching } from './matching'
import { Button } from '@/components/ui/button'
import type { administration } from '@/lib/backups/admin'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { Load, api, date, size, Table } from './shared'

type Settings = Awaited<ReturnType<typeof administration>>
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid content-start gap-1.5 text-xs font-medium">
      {label}
      {children}
    </label>
  )
}
function split(value: string) {
  return value
    .split(/[\n,]/)
    .map((v) => v.trim())
    .filter(Boolean)
}
function clock(minute: number) {
  return [Math.floor(minute / 60), minute % 60].map((v) => String(v).padStart(2, '0')).join(':')
}
const form = 'grid gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3'
const sections = [
  'Devices',
  'Profiles',
  'Schedules',
  'Retention',
  'Migration',
  'Inventory Matching',
  'Operations',
]
export function Admin() {
  const [tab, select] = useState('Devices')
  const [key, edit] = useState('')
  const [message, notify] = useState('')
  const [busy, wait] = useState(false)
  const [revision, bump] = useState(0)
  async function save(path: string, payload: unknown) {
    wait(true)
    try {
      await api('admin/' + path, payload)
      notify(path === 'manual' ? 'Manual run queued.' : 'Saved.')
      edit('')
      bump((v) => v + 1)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not save changes.')
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {sections.map((t) => (
          <Button
            size="sm"
            variant={tab === t ? 'secondary' : 'ghost'}
            key={t}
            onClick={() => {
              select(t)
              edit('')
              notify('')
            }}
          >
            {t}
          </Button>
        ))}
        <span role="status" className="text-xs">
          {message}
        </span>
      </div>
      {tab === 'Migration' ? (
        <Migration />
      ) : tab === 'Inventory Matching' ? (
        <Matching />
      ) : (
        <Load<Settings> path="admin" key={revision}>
          {(data) => {
            const { devices, profiles, owners, schedules, worker } = data
            const d = devices.find((d) => d.id === key)
            const p = profiles.find((p) => p.id === key)
            const s = schedules.find((s) => s.id === key)
            const groups = Array.from(
              new Set([...devices.flatMap((d) => d.groups), ...schedules.map((s) => s.group_name)]),
            )
            const picker = (title: string, list: { id: string; name: string }[]) => (
              <select
                aria-label={title}
                className={SELECT_CLS + ' max-w-sm'}
                value={key}
                onChange={(e) => edit(e.target.value)}
              >
                <option value="">{title}</option>
                {list.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )
            if (tab === 'Devices')
              return (
                <>
                  <Link
                    href="/inventory/collection?service=backup"
                    className="self-center text-sm font-medium text-primary hover:underline"
                  >
                    Enroll from Inventory
                  </Link>
                  {picker(
                    'New device',
                    devices.map((d) => ({ id: d.id, name: d.site + ' / ' + d.name })),
                  )}
                  <form
                    key={key}
                    className={form}
                    onSubmit={(e) => {
                      e.preventDefault()
                      const v = Object.fromEntries(new FormData(e.currentTarget)) as Record<
                        string,
                        string
                      >
                      const owner = owners.find((o) => o.id === v.owner)
                      save('device', {
                        ...v,
                        id: d?.id,
                        groups: split(v.groups),
                        username: v.username || undefined,
                        password: v.password || undefined,
                        asset: owner?.kind === 'asset' ? owner.id : null,
                        stack: owner?.kind === 'stack' ? owner.id : null,
                        platform: d?.platform ?? v.platform,
                      })
                    }}
                  >
                    <Field label="Device name">
                      <input name="name" className={INPUT_CLS} required defaultValue={d?.name} />
                    </Field>
                    <Field label="Site">
                      <input name="site" className={INPUT_CLS} required defaultValue={d?.site} />
                    </Field>
                    <Field label="IP address">
                      <input name="ip" className={INPUT_CLS} required defaultValue={d?.ip} />
                    </Field>
                    <Field label="Platform">
                      <select
                        name="platform"
                        disabled={!!d}
                        defaultValue={d?.platform}
                        className={SELECT_CLS}
                      >
                        <option value="iosxe">IOS XE</option>
                        <option value="nxos">NX-OS</option>
                        <option value="apic">APIC</option>
                      </select>
                    </Field>
                    <Field label="Groups, comma separated">
                      <input
                        name="groups"
                        className={INPUT_CLS}
                        required
                        defaultValue={d?.groups.join(', ')}
                      />
                    </Field>
                    <Field label="Inventory link">
                      <select
                        name="owner"
                        className={SELECT_CLS}
                        defaultValue={d?.asset ?? d?.stack ?? ''}
                      >
                        <option value="">Unlinked</option>
                        {owners.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name} ({o.kind})
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="SSH username">
                      <input
                        name="username"
                        autoComplete="off"
                        required={!d}
                        className={INPUT_CLS}
                      />
                    </Field>
                    <Field label="SSH password">
                      <input
                        name="password"
                        type="password"
                        autoComplete="new-password"
                        required={!d}
                        className={INPUT_CLS}
                        placeholder={d ? 'Leave both blank to keep credentials' : ''}
                      />
                    </Field>
                    <Button className="self-end" disabled={busy}>
                      {d ? 'Update device' : 'Add device'}
                    </Button>
                  </form>
                  <p className="text-xs text-subtle">
                    Saving a device does not start collection. Choose a group and matching platform
                    under Schedules.
                  </p>
                </>
              )
            if (tab === 'Profiles')
              return (
                <>
                  {picker(
                    'New profile',
                    profiles.map((p) => ({ ...p, name: p.name + ' v' + p.version })),
                  )}
                  <form
                    key={key}
                    className={form}
                    onSubmit={(e) => {
                      e.preventDefault()
                      const v = Object.fromEntries(new FormData(e.currentTarget)) as Record<
                        string,
                        string
                      >
                      save('profile', {
                        ...v,
                        commands: split(v.commands),
                        exclusions: split(v.exclusions),
                      })
                    }}
                  >
                    <Field label="Profile name">
                      <input className={INPUT_CLS} name="name" required defaultValue={p?.name} />
                    </Field>
                    <Field label="Platform">
                      <select className={SELECT_CLS} name="platform" defaultValue={p?.platform}>
                        <option value="iosxe">IOS XE</option>
                        <option value="nxos">NX-OS</option>
                        <option value="apic">APIC</option>
                      </select>
                    </Field>
                    <p className="text-xs text-subtle">
                      Each save creates a version. Existing schedules keep their selected version.
                      For APIC use only “snapshot”.
                    </p>
                    <Field label="Ordered commands, one per line">
                      <textarea
                        className={INPUT_CLS}
                        rows={9}
                        required
                        name="commands"
                        defaultValue={p?.commands.join('\n')}
                      />
                    </Field>
                    <Field label="Additional diff exclusions, one line prefix per row">
                      <textarea
                        className={INPUT_CLS}
                        rows={9}
                        name="exclusions"
                        defaultValue={p?.exclusions.join('\n')}
                      />
                    </Field>
                    <div>
                      <h3 className="mb-2 text-xs">Approved commands</h3>
                      <pre className="max-h-44 overflow-auto text-xs">
                        {data.commands.join('\n')}
                      </pre>
                    </div>
                    <Button disabled={busy}>Save new version</Button>
                  </form>
                </>
              )
            if (tab === 'Schedules')
              return (
                <>
                  {picker(
                    'New schedule',
                    schedules.map((s) => ({
                      ...s,
                      name:
                        s.group_name +
                        ' / ' +
                        profiles.find((p) => p.id === s.profile)?.name +
                        ' · ' +
                        clock(s.minute),
                    })),
                  )}
                  <form
                    key={key}
                    className={form}
                    onSubmit={(e) => {
                      e.preventDefault()
                      const v = Object.fromEntries(new FormData(e.currentTarget)) as Record<
                        string,
                        string
                      >
                      const [h, m] = v.time.split(':').map(Number)
                      save('schedule', {
                        ...v,
                        id: s?.id,
                        enabled: !!v.enabled,
                        minute: 60 * h + m,
                        hours: +v.hours,
                        concurrency: +v.concurrency,
                        timeout: +v.timeout,
                        retries: +v.retries,
                      })
                    }}
                  >
                    <Field label="Device group">
                      <select
                        name="group_name"
                        className={SELECT_CLS}
                        required
                        defaultValue={s?.group_name}
                      >
                        {groups.map((g) => (
                          <option key={g}>{g}</option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Command profile">
                      <select
                        name="profile"
                        className={SELECT_CLS}
                        defaultValue={s?.profile ?? 'iosxe-configuration'}
                        onChange={(e) => {
                          if (s) return
                          const hours = e.currentTarget.form?.elements.namedItem('hours')
                          const profile = profiles.find((p) => p.id === e.currentTarget.value)
                          if (hours instanceof HTMLSelectElement)
                            hours.value = profile?.commands.includes('show run') ? '6' : '24'
                        }}
                      >
                        {profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} v{p.version}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Repeat every">
                      <select name="hours" className={SELECT_CLS} defaultValue={s?.hours ?? 6}>
                        {[1, 2, 3, 4, 6, 8, 12, 24].map((h) => (
                          <option key={h} value={h}>
                            {h} h
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Reference time">
                      <input
                        name="time"
                        className={INPUT_CLS}
                        type="time"
                        defaultValue={clock(s?.minute ?? 0)}
                        required
                      />
                    </Field>
                    <Field label="Time zone">
                      <input
                        name="zone"
                        className={INPUT_CLS}
                        defaultValue={s?.zone ?? 'Asia/Jakarta'}
                        required
                      />
                    </Field>
                    <Field label="Concurrent devices">
                      <input
                        type="number"
                        required
                        min={1}
                        max={50}
                        name="concurrency"
                        className={INPUT_CLS}
                        defaultValue={s?.concurrency ?? 5}
                      />
                    </Field>
                    <Field label="Command timeout in seconds">
                      <input
                        required
                        type="number"
                        min={1}
                        max={600}
                        name="timeout"
                        className={INPUT_CLS}
                        defaultValue={s?.timeout ?? 120}
                      />
                    </Field>
                    <Field label="Retries">
                      <input
                        type="number"
                        required
                        min={0}
                        max={3}
                        name="retries"
                        className={INPUT_CLS}
                        defaultValue={s?.retries ?? 1}
                      />
                    </Field>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" name="enabled" defaultChecked={s?.enabled} />
                      Enable automatic collection
                    </label>
                    <Button disabled={busy || !groups.length}>Save schedule</Button>
                  </form>
                  {!groups.length && <p>Add a device group first.</p>}
                  <Table head={['Group', 'Profile', 'Timing', 'Collection']}>
                    {schedules.map((s) => {
                      const profile = profiles.find((p) => p.id === s.profile)
                      return (
                        <tr key={s.id}>
                          <td>
                            <button
                              className="cursor-pointer text-primary"
                              onClick={() => edit(s.id)}
                            >
                              {s.group_name}
                            </button>
                          </td>
                          <td>
                            {profile?.name} v{profile?.version}
                          </td>
                          <td>
                            {s.enabled
                              ? clock(s.minute) + ' ' + s.zone + ' · every ' + s.hours + ' h'
                              : 'Manual only'}
                          </td>
                          <td>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy || !!s.manual}
                              onClick={() => save('manual', { schedule: s.id })}
                            >
                              {s.manual ? 'Queued' : 'Run now'}
                            </Button>
                          </td>
                        </tr>
                      )
                    })}
                  </Table>
                </>
              )
            if (tab === 'Retention')
              return (
                <>
                  <p>
                    Applies to future results. Leave days blank to keep a category indefinitely.
                  </p>
                  {data.retention.map((r) => (
                    <form
                      key={r.category}
                      className="flex max-w-md items-end gap-4"
                      onSubmit={(e) => {
                        e.preventDefault()
                        const value = new FormData(e.currentTarget).get('days')
                        save('retention', {
                          category: r.category,
                          days: value ? Number(value) : null,
                        })
                      }}
                    >
                      <Field label={r.category + ' · days'}>
                        <input
                          className={INPUT_CLS}
                          name="days"
                          type="number"
                          min={1}
                          max={36500}
                          defaultValue={r.days ?? ''}
                          placeholder="Indefinite"
                        />
                      </Field>
                      <Button variant="outline" disabled={busy}>
                        Save
                      </Button>
                    </form>
                  ))}
                </>
              )
            return (
              <div className="space-y-4">
                <p>
                  Encrypted content · {size(data.storage.bytes)} across {data.storage.items} unique
                  outputs
                </p>
                <p>
                  {worker
                    ? `Last contact ${date(worker.seen)} · ${worker.health.pending} pending · ${worker.health.blocked} quarantined · ${size(worker.health.free)} free · oldest pending ${date(worker.health.oldest)}`
                    : 'Worker has not connected yet.'}
                </p>
                <Button onClick={() => bump((v) => v + 1)} variant="outline">
                  Refresh status
                </Button>
                {data.issues.length > 0 && (
                  <details>
                    <summary>Recent compliance sync issues</summary>
                    {data.issues.map((r, i) => (
                      <p key={i}>
                        {r.name} · {r.sync}
                      </p>
                    ))}
                  </details>
                )}
                <h2 className="font-medium">Latest access events</h2>
                <Table head={['Time', 'User ID', 'Action', 'Target', 'Status']}>
                  {data.audit.map((a, i) => (
                    <tr key={i}>
                      <td>{date(a.at)}</td>
                      <td>{a.actor}</td>
                      <td>{a.action}</td>
                      <td>{a.target}</td>
                      <td>{a.outcome}</td>
                    </tr>
                  ))}
                </Table>
              </div>
            )
          }}
        </Load>
      )}
    </>
  )
}
