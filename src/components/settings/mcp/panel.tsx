'use client'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { readPanel, manage } from '@/lib/mcp/actions'
import { button, card, Code, date, grid, status, type Data } from './shared'
import { Access, Config } from './access'
import { Playground } from './playground'
import { Setup } from './setup'

const tabs = [
  'Overview',
  'Access Tokens',
  'Playground',
  'Activity Logs',
  'Configuration',
  'Setup Guide',
]
function Events({ events }: { events: Data['events'] }) {
  return (
    <div className="divide-y divide-border">
      {!events.length && <p className="text-subtle">No events in this period.</p>}
      {events.map((e) => (
        <details key={e.id} className="py-3">
          <summary className="cursor-pointer">
            <span className="inline-flex w-[95%] flex-wrap justify-between gap-2">
              <span>
                {e.client} · {e.tool}
              </span>
              <span className="text-xs text-subtle">
                {e.kind} · {e.outcome} · {e.duration} ms · {date(e.at)}
              </span>
            </span>
          </summary>
          <Code
            text={JSON.stringify(
              { actor: e.actor, ip: e.ip, tokenId: e.tokenId, params: e.params, count: e.count },
              null,
              2,
            )}
          />
        </details>
      ))}
    </div>
  )
}
function Overview({ data: d }: { data: Data }) {
  const total = d.metrics.reduce((n, v) => n + v._count, 0)
  const success = d.metrics.find((v) => v.outcome === 'ok')?._count ?? 0
  const duration = d.metrics.reduce((n, v) => n + (v._sum.duration ?? 0), 0)
  const max = Math.max(1, ...d.timeline.map((v) => v.calls))
  const span = d.days * 86400000
  const hourly = span < 2 * 86400000
  const count = hourly ? 24 : Math.round(span / 86400000)
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {Object.entries({
          'Active tokens': d.tokens.filter((t) => status(t) === 'Active').length,
          'Tool requests': total,
          'Success rate': total ? Math.round((100 * success) / total) + '%' : '—',
          'Mean duration': total ? Math.round(duration / total) + ' ms' : '—',
          'Failed sign-ins': d.denied,
        }).map(([k, v]) => (
          <div className="rounded-xl border border-border bg-card p-4" key={k}>
            <p className="text-xs text-subtle">{k}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{v}</p>
          </div>
        ))}
      </div>
      <section className={card}>
        <h3 className="font-semibold">Tool requests per {hourly ? 'hour' : 'day'}</h3>
        <div className="flex h-32 items-end gap-1 border-b border-border">
          {Array.from({ length: count }, (_, i) => {
            const calls = d.timeline.find((v) => v.bucket === i)?.calls ?? 0
            const label =
              date(new Date(new Date(d.since).getTime() + i * (hourly ? 3600000 : 86400000))) +
              ' · ' +
              calls +
              ' requests'
            return (
              <div
                key={i}
                aria-label={label}
                title={label}
                className="min-h-px flex-1 rounded-t bg-primary/80"
                style={{ height: (100 * calls) / max + '%' }}
              />
            )
          })}
        </div>
        <div className="flex justify-between text-xs text-subtle">
          <span>{date(d.since)}</span>
          <span>Peak {max === 1 && !total ? 0 : max}</span>
          <span>Now</span>
        </div>
      </section>
      <div className={grid + ' lg:grid-cols-2'}>
        {[d.topTools, d.clients].map((rows, i) => (
          <section key={i} className={card}>
            <h3 className="font-semibold">{i ? 'Most active clients' : 'Most used tools'}</h3>
            {!rows.length && <p className="text-subtle">No requests yet.</p>}
            {rows.map((r) => {
              const name = 'tool' in r ? r.tool : r.client
              return (
                <div key={name} className="flex justify-between">
                  <span>{name}</span>
                  <strong>{r._count}</strong>
                </div>
              )
            })}
          </section>
        ))}
      </div>
      <section className={card}>
        <h3 className="font-semibold">Recent activity</h3>
        <Events events={d.recent} />
      </section>
    </>
  )
}
export default function Panel() {
  const [tab, setTab] = useState(tabs[0])
  const [data, setData] = useState<Data>()
  const [days, setDays] = useState(1)
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(0)
  const [version, refresh] = useState(0)
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    const timer = setTimeout(() => {
      readPanel({ days, filter, page }).then(
        (d) => {
          if (active) {
            setData(d)
            setFailed(false)
          }
        },
        () => {
          if (active) setFailed(true)
        },
      )
    }, 150)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [days, filter, page, version, tab])
  async function save(command: unknown) {
    if (busy) return false
    setBusy(true)
    try {
      const result = await manage(command)
      if (result.error) {
        toast.error(result.error)
        return false
      }
      setSecret(result.secret ?? '')
      refresh((n) => n + 1)
      toast.success('Saved')
      return true
    } catch {
      toast.error('Unable to save changes')
      return false
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="max-w-6xl space-y-5 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="font-serif text-xl font-semibold">MCP Server</h2>
          {data && (
            <span className="text-xs text-subtle">
              {data.config.enabled ? '● Enabled' : '○ Disabled'}
            </span>
          )}
        </div>
        <div className="flex gap-2">
          {(tab === tabs[0] || tab === tabs[3]) && (
            <select
              aria-label="Period"
              className={SELECT_CLS}
              value={days}
              onChange={(e) => {
                setDays(Number(e.target.value))
                setPage(0)
              }}
            >
              <option value={1}>24 hours</option>
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
            </select>
          )}
          <button className={button} onClick={() => refresh((n) => n + 1)}>
            Refresh
          </button>
        </div>
      </header>
      <nav className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            className="rounded-md px-3 py-2 text-xs font-medium text-subtle aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm"
            onClick={() => {
              setTab(t)
              setSecret('')
            }}
          >
            {t}
          </button>
        ))}
      </nav>
      {secret && (
        <section className={card}>
          <b>Copy your token now. It will only appear once.</b>
          <Code text={secret} />
          <button className={button} onClick={() => setSecret('')}>
            Dismiss
          </button>
        </section>
      )}
      {failed ? (
        <p role="alert">Unable to load MCP settings. Check access and refresh.</p>
      ) : !data ? (
        <p>Loading…</p>
      ) : (
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {tab === tabs[0] && <Overview data={data} />}
          {tab === tabs[1] && <Access data={data} save={save} />}
          {tab === tabs[2] && <Playground data={data} />}
          {tab === tabs[3] && (
            <section className={card}>
              <input
                aria-label="Filter activity"
                className={INPUT_CLS}
                placeholder="Filter by client, tool, event or outcome"
                value={filter}
                maxLength={100}
                onChange={(e) => {
                  setFilter(e.target.value)
                  setPage(0)
                }}
              />
              <Events events={data.events.slice(0, 25)} />
              <div className="flex items-center gap-3">
                <button className={button} disabled={!page} onClick={() => setPage(page - 1)}>
                  Previous
                </button>
                Page {page + 1}
                <button
                  className={button}
                  disabled={data.events.length <= 25}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </div>
            </section>
          )}
          {tab === tabs[4] && <Config key={JSON.stringify(data.config)} data={data} save={save} />}
          {tab === tabs[5] && <Setup />}
        </fieldset>
      )}
    </div>
  )
}
