'use client'

import { useState } from 'react'
import { IconArrowLeft, IconRefresh, IconDownload, IconGitCompare } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import type { overview, CaptureRow, ResultRow, compare, search } from '@/lib/backups/read'
import { Admin } from './admin'
import { api, Load, Empty, Status, Table, date, size } from './shared'

type Devices = Awaited<ReturnType<typeof overview>>
type Selection = Pick<ResultRow, 'capture' | 'ordinal' | 'command' | 'collected' | 'archive_date'>
type Open = (row: Selection) => void
const link = 'cursor-pointer font-medium text-primary hover:underline'
const captured = (row: Pick<Selection, 'archive_date' | 'collected'>) =>
  row.archive_date ?? date(row.collected)
const time = (r: Selection) => r.command + ' · ' + captured(r)

export function BackupWorkspace({ admin, owner }: { admin: boolean; owner?: string }) {
  const [managed, setManaged] = useState(owner?.startsWith('managed:') ? owner.slice(8) : undefined)
  const [tab, select] = useState(managed ? 'History' : 'Devices')
  const [refresh, reload] = useState(0)
  const [device, choose] = useState('')
  const [filter, filterBy] = useState(managed ? undefined : owner)
  const [focus, inspect] = useState<Selection>()
  const [left, pin] = useState<Selection>()
  const [query, find] = useState('')
  const [changed, onlyChanges] = useState(false)
  const [offset, page] = useState(0)
  function go(next: string, key = '') {
    if (next !== 'History') setManaged(undefined)
    select(next)
    choose(key)
    page(0)
  }
  function update() {
    reload(refresh + 1)
  }
  return (
    <div className="min-w-0 text-sm">
      <header className="flex h-16 items-center justify-between gap-3 border-b border-border px-4 md:px-8">
        <h1 className="font-serif text-[18px] font-semibold">Backups</h1>
        <Button size="sm" variant="outline" onClick={update}>
          <IconRefresh />
          Refresh
        </Button>
      </header>
      <div className="space-y-5 px-4 py-5 md:px-8">
        <nav className="flex gap-5 overflow-auto border-b border-border">
          {['Devices', 'History', 'Search', ...(admin ? ['Administration'] : [])].map((t) => (
            <button
              key={t}
              aria-current={tab === t ? 'page' : undefined}
              className={
                'cursor-pointer border-b-2 pb-2 text-sm font-medium ' +
                (tab === t
                  ? 'border-primary text-primary'
                  : 'border-transparent text-subtle hover:text-foreground')
              }
              onClick={() => go(t)}
            >
              {t}
            </button>
          ))}
        </nav>
        {left && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted p-3 text-xs">
            <IconGitCompare size={16} />
            Comparing from {time(left)}. Open another result for this device.
            <button className={link} onClick={() => pin(undefined)}>
              Clear
            </button>
          </div>
        )}
        {tab === 'Administration' && admin ? (
          <Admin key={refresh} />
        ) : (
          <Load<Devices> key={refresh} path="overview">
            {(devices) => {
              const rows = devices.filter(
                (d) =>
                  (!filter || d.stack === filter || d.asset === filter) &&
                  (!changed || d.changed) &&
                  [d.name, d.site, d.platform]
                    .join(' ')
                    .toLowerCase()
                    .includes(query.toLowerCase()),
              )
              if (tab === 'Devices')
                return (
                  <>
                    <div className="flex flex-wrap items-center gap-4">
                      <input
                        type="search"
                        className={INPUT_CLS + ' max-w-sm'}
                        aria-label="Filter devices"
                        placeholder="Filter by device, site or platform"
                        value={query}
                        onChange={(e) => find(e.target.value)}
                      />
                      <label className="flex gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={changed}
                          onChange={(e) => onlyChanges(e.target.checked)}
                        />
                        Changed devices
                      </label>
                      {filter && (
                        <button className={link} onClick={() => filterBy(undefined)}>
                          Show all devices
                        </button>
                      )}
                      <span className="ml-auto text-xs text-subtle">
                        {rows.length} devices ·{' '}
                        {
                          rows.filter((d) =>
                            ['failed', 'unreachable', 'partial'].includes(d.status ?? ''),
                          ).length
                        }{' '}
                        need attention
                      </span>
                    </div>
                    {rows.length ? (
                      <Table
                        head={[
                          'Device',
                          'Site',
                          'Latest attempt',
                          'Last running config',
                          'Last change',
                          '',
                        ]}
                      >
                        {rows.map((d) => (
                          <tr key={d.id}>
                            <td>
                              <button className={link} onClick={() => go('History', d.id)}>
                                {d.name}
                              </button>
                              <div className="mt-1 text-faint">
                                {d.archive
                                  ? d.platform === 'apic'
                                    ? 'APIC archive'
                                    : 'Historical CLI'
                                  : d.platform.toUpperCase()}
                              </div>
                            </td>
                            <td>{d.site}</td>
                            <td>
                              <Status value={d.status} />
                              <div className="mt-1 text-subtle">
                                {d.archive_date ?? date(d.attempt)}
                              </div>
                            </td>
                            <td>{d.configured_day ?? date(d.configured)}</td>
                            <td>{d.changed_day ?? date(d.changed)}</td>
                            <td>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => go('History', d.id)}
                              >
                                View history
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </Table>
                    ) : devices.length ? (
                      <Empty title="No matching devices">
                        Check the filters or inventory link.
                      </Empty>
                    ) : (
                      <Empty title="No backup devices yet">
                        {admin ? (
                          <>
                            <p>
                              Add a device and assign a collection profile to its group. Schedules
                              stay off until enabled.
                            </p>
                            <Button className="mt-4" onClick={() => go('Administration')}>
                              Add a device
                            </Button>
                          </>
                        ) : (
                          <>Devices will appear here when an administrator adds them.</>
                        )}
                      </Empty>
                    )}
                  </>
                )
              if (tab === 'Search') return <Search devices={devices} open={inspect} />
              const selected = devices.find((d) => d.id === device)
              return (
                <>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button variant="ghost" size="sm" onClick={() => go('Devices')}>
                      <IconArrowLeft />
                      Devices
                    </Button>
                    <select
                      aria-label="Device history"
                      disabled={!!managed}
                      className={SELECT_CLS + ' max-w-xs'}
                      value={device}
                      onChange={(e) => go('History', e.target.value)}
                    >
                      <option value="">All devices</option>
                      {devices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.site} / {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {managed && (
                    <button
                      className={link}
                      onClick={() => {
                        setManaged(undefined)
                        page(0)
                      }}
                    >
                      Clear managed device filter
                    </button>
                  )}
                  {selected && selected.platform !== 'apic' && (
                    <details className="rounded-xl border border-border p-4" open>
                      <summary className="mb-2 cursor-pointer font-medium">
                        Latest state · {selected.name}
                      </summary>
                      <p className="mb-3 text-xs text-subtle">
                        Each command shows its own capture time. Check history for newer failed
                        attempts.
                      </p>
                      <Commands path={'devices/' + device + '/latest'} open={inspect} />
                    </details>
                  )}
                  <Load<CaptureRow[]>
                    path={
                      'runs?offset=' +
                      offset +
                      (device ? '&device=' + device : '') +
                      (managed ? '&managed=' + encodeURIComponent(managed) : '')
                    }
                  >
                    {(captures) => (
                      <>
                        <div className="divide-y divide-border">
                          {captures.map((c) => (
                            <Capture
                              key={c.id}
                              row={c}
                              admin={admin}
                              refresh={update}
                              open={inspect}
                            />
                          ))}
                        </div>
                        {!captures.length && (
                          <Empty title="No captures on this page">
                            History starts with the first collection in Backups.
                          </Empty>
                        )}
                        <div className="flex gap-3">
                          {offset > 0 && (
                            <Button variant="outline" onClick={() => page(offset - 50)}>
                              Newer
                            </Button>
                          )}
                          {captures.length === 50 && (
                            <Button variant="outline" onClick={() => page(offset + 50)}>
                              Older
                            </Button>
                          )}
                        </div>
                      </>
                    )}
                  </Load>
                </>
              )
            }}
          </Load>
        )}
      </div>
      {focus && (
        <Inspector
          key={focus.capture + focus.ordinal}
          row={focus}
          left={left}
          close={() => inspect(undefined)}
          pin={() => {
            pin(focus)
            inspect(undefined)
          }}
        />
      )}
    </div>
  )
}

function Capture({
  row: c,
  admin,
  open,
  refresh,
}: {
  row: CaptureRow
  admin: boolean
  open: Open
  refresh: () => void
}) {
  const [expanded, toggle] = useState(false)
  const [error, fail] = useState('')
  const apic = c.platform === 'apic'
  return (
    <section className="py-3">
      <div className="flex flex-wrap items-center gap-4 text-xs">
        <button
          aria-expanded={expanded}
          className="min-w-48 cursor-pointer text-left"
          onClick={() => toggle(!expanded)}
        >
          <span className={link}>
            {expanded ? '−' : '+'} {c.name}
          </span>{' '}
          · {c.site}
          <div className="mt-1 text-subtle">{captured(c)}</div>
        </button>
        <span>
          {c.profile} v{c.version}
        </span>
        {c.managed && (
          <a className={link} href={'/inventory/managed/' + c.managed}>
            {c.managed_name} · {c.hardware || 'Hardware unknown'}
          </a>
        )}
        <Status value={c.status} />
        <div className="ml-auto flex items-center gap-2">
          {(!apic || admin) && c.status !== 'unreachable' && !(apic && c.partial) && (
            <Button asChild size="sm" variant="outline">
              <a href={'/api/backups/captures/' + c.id + '/download'} download>
                <IconDownload />
                {c.partial ? 'Partial export' : 'Original'}
              </a>
            </Button>
          )}
          {admin && (
            <Button
              size="sm"
              variant="destructive"
              onClick={async () => {
                if (!confirm('Delete this capture and its remaining outputs?')) return
                try {
                  await api('admin/delete', { capture: c.id })
                  refresh()
                } catch {
                  fail('Could not delete this capture.')
                }
              }}
            >
              Delete
            </Button>
          )}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {expanded && (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-subtle">
            {c.archive_path ?? 'Run ' + c.run} · {c.run_status}
            {c.archive_date ? ' · Date only' : ''}
          </p>
          {!apic && <Commands path={'captures/' + c.id} open={open} />}
        </div>
      )}
    </section>
  )
}
function Commands({ path, open }: { path: string; open: Open }) {
  return (
    <Load<ResultRow[]> path={path}>
      {(rows) =>
        rows.length ? (
          <Table head={['Command', 'Collected', 'Outcome', 'Size', 'Change']}>
            {rows.map((r) => (
              <tr key={r.capture + r.ordinal}>
                <td>
                  <button
                    className={link + ' font-mono disabled:text-subtle'}
                    disabled={r.expired}
                    onClick={() => open(r)}
                  >
                    {r.command}
                  </button>
                </td>
                <td>{captured(r)}</td>
                <td>
                  {r.expired ? 'Expired' : <Status value={r.status} />}
                  {path.endsWith('/latest') && r.latest_attempt !== r.collected && (
                    <div className="mt-1 text-destructive">
                      Newer attempt {r.latest_status} · {date(r.latest_attempt)}
                    </div>
                  )}
                </td>
                <td>{r.size == null ? '—' : size(r.size)}</td>
                <td>{r.changed === null ? '—' : r.changed ? 'Changed' : 'Unchanged'}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <p className="text-subtle">No command results.</p>
        )
      }
    </Load>
  )
}
function Inspector({
  row,
  left,
  close,
  pin,
}: {
  row: Selection
  left?: Selection
  close: () => void
  pin: () => void
}) {
  const [mode, set] = useState('Output')
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <DialogContent className="min-w-0 grid-cols-[minmax(0,1fr)] sm:max-w-[92vw]">
        <DialogTitle>{time(row)}</DialogTitle>
        <DialogDescription>
          Unmasked output may include credentials. Capture {row.capture}
        </DialogDescription>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={pin}>
            Use as comparison base
          </Button>
          {left &&
            ['Output', 'Normalized diff', 'Raw diff'].map((m) => (
              <Button
                key={m}
                variant={mode === m ? 'secondary' : 'outline'}
                size="sm"
                onClick={() => set(m)}
              >
                {m}
              </Button>
            ))}
        </div>
        {mode === 'Output' ? (
          <Load<{ text: string }> path={'captures/' + row.capture + '/output/' + row.ordinal}>
            {(r) => (
              <pre className="max-h-[63vh] min-w-0 overflow-auto rounded-lg bg-muted p-4 font-mono text-xs leading-5">
                {r.text || '(empty output)'}
              </pre>
            )}
          </Load>
        ) : (
          <Load<Awaited<ReturnType<typeof compare>>>
            path="compare"
            body={{ left, right: row, raw: mode === 'Raw diff' }}
          >
            {(changes) => (
              <div className="min-w-0">
                <p className="mb-2 text-xs">
                  From {time(left!)} · +{changes.reduce((n, c) => n + (c.added ? c.count : 0), 0)} /
                  −{changes.reduce((n, c) => n + (c.removed ? c.count : 0), 0)}
                </p>
                <pre className="max-h-[60vh] overflow-auto rounded-lg bg-muted p-4 font-mono text-xs leading-5">
                  {changes.map((c, i) => (
                    <span
                      key={i}
                      className={c.added ? 'bg-emerald-500/20' : c.removed ? 'bg-red-500/20' : ''}
                    >
                      {c.value.replace(/^(?=.)/gm, c.added ? '+ ' : c.removed ? '− ' : '  ')}
                    </span>
                  ))}
                </pre>
              </div>
            )}
          </Load>
        )}
      </DialogContent>
    </Dialog>
  )
}
function Search({ devices, open }: { devices: Devices; open: Open }) {
  const [body, submit] = useState<Record<string, unknown>>()
  return (
    <>
      <form
        className="grid grid-cols-1 gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault()
          const values = Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => v))
          for (const k of ['from', 'to'])
            if (values[k]) values[k] = new Date(String(values[k])).toISOString()
          submit(values)
        }}
      >
        <input
          className={INPUT_CLS}
          name="q"
          placeholder="IP address, VLAN or config text"
          aria-label="Search text"
          required
        />
        <select className={SELECT_CLS} name="mode" aria-label="Search scope">
          <option value="latest">Latest configurations</option>
          <option value="history">Configuration history</option>
          <option value="operational">Command and date range</option>
        </select>
        <select name="device" aria-label="Search device" className={SELECT_CLS}>
          <option value="">All devices</option>
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.site} / {d.name}
            </option>
          ))}
        </select>
        <input name="site" className={INPUT_CLS} placeholder="Exact site" aria-label="Site" />
        <input
          name="command"
          className={INPUT_CLS}
          placeholder="Exact command"
          aria-label="Command"
        />
        <label className="flex items-center gap-2">
          From
          <input className={INPUT_CLS} name="from" type="datetime-local" />
        </label>
        <label className="flex items-center gap-2">
          Until
          <input className={INPUT_CLS} name="to" type="datetime-local" />
        </label>
        <Button type="submit">Search</Button>
      </form>
      {body && (
        <Load<Awaited<ReturnType<typeof search>>> path="search" body={body}>
          {({ hits, next, scanned }) => (
            <div className="space-y-3">
              <p>
                {hits.length} matches on this page
                {scanned !== null ? ' · ' + scanned + ' outputs scanned' : ''}
              </p>
              {hits.map((h) => (
                <button
                  key={h.capture + h.ordinal}
                  className="block cursor-pointer text-left text-sm hover:text-primary"
                  onClick={() => open(h)}
                >
                  {h.site} / {h.name} · {time(h)}
                </button>
              ))}
              {next !== null && (
                <Button variant="outline" onClick={() => submit({ ...body, offset: next })}>
                  Search next batch
                </Button>
              )}
            </div>
          )}
        </Load>
      )}
    </>
  )
}
