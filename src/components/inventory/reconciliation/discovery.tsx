'use client'
import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import type { historicalPlan, livePlan, health } from '@/lib/inventory/reconciliation/query'
import { Review, input, link, select } from './review'

type Plan = Awaited<ReturnType<typeof livePlan | typeof historicalPlan>>
type Choices = { id: string; name: string; ip: string | null; status: string }[]
function pages(offset: number, set: (n: number) => void, total: number) {
  return (
    <div className="flex items-center justify-end gap-3 text-xs text-subtle">
      <span>
        {total ? offset + 1 : 0}–{Math.min(total, offset + 50)} of {total}
      </span>
      <Button size="sm" variant="outline" disabled={!offset} onClick={() => set(offset - 50)}>
        Previous
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={offset + 50 >= total}
        onClick={() => set(offset + 50)}
      >
        Next
      </Button>
    </div>
  )
}
export function Discovery({
  plan,
  history,
  admin,
  choices,
  q,
}: {
  plan: Plan
  history: boolean
  admin: boolean
  choices: Choices
  q: string
}) {
  const [query, search] = useState(q),
    [status, filter] = useState('All'),
    [kind, source] = useState('All')
  const [offset, page] = useState(0),
    [active, setActive] = useState(''),
    [owner, choose] = useState('')
  const rows = plan.rows.filter(
    (r) =>
      (kind === 'All' || kind === r.kind) &&
      [r.name, r.ip, 'serial' in r ? r.serial : r.site, r.basis]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
  )
  const visible = rows.filter((r) => status === 'All' || status === r.status)
  const byId = new Map(choices.map((m) => [m.id, m]))
  const range = 'range' in plan ? plan.range : undefined
  const action = history ? 'history' : 'live',
    token = plan.token
  const batch = visible.filter((r) => r.status === 'Ready' || r.status === 'Create').slice(0, 10000)
  const count = batch.reduce((n, r) => n + ('count' in r ? r.count : 1), 0)
  const newCount = new Set(batch.filter((r) => r.status === 'Create').map((r) => r.ip)).size
  const reset = () => {
    page(0)
    setActive('')
    choose('')
  }
  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-subtle">
        {history
          ? 'Review unassigned captures by source. A full local day must fit within one identity period. Narrow the date range before assigning a reused hostname to different owners.'
          : 'Link ACI, Legacy and Backup targets to managed devices. Use Hardware sources to register equipment or change the primary technical source. Collection schedules stay unchanged.'}
      </p>
      {history && (
        <form className="flex flex-wrap items-end gap-3 text-xs">
          <input type="hidden" name="view" value="history" />
          <label>
            From (Jakarta)
            <input
              className={input + ' block'}
              type="date"
              name="from"
              defaultValue={range?.from}
            />
          </label>
          <label>
            Through
            <input
              className={input + ' block'}
              type="date"
              name="through"
              defaultValue={range?.through}
            />
          </label>
          <Button size="sm" variant="outline">
            Review dates
          </Button>
          <Link className={link} href="/inventory/discovered?view=history">
            All dates
          </Link>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          className={input}
          placeholder="Search identity or reason"
          aria-label="Filter evidence"
          value={query}
          onChange={(e) => {
            search(e.target.value)
            reset()
          }}
        />
        {!history && (
          <select
            className={select}
            aria-label="Source"
            value={kind}
            onChange={(e) => {
              source(e.target.value)
              reset()
            }}
          >
            {['All', 'ACI', 'LEGACY', 'BACKUP'].map((v) => (
              <option key={v} value={v}>
                {v === 'All' ? 'All sources' : v}
              </option>
            ))}
          </select>
        )}
        {admin && (
          <div className="ml-auto">
            <Review
              title={'Apply ' + count + ' ready ' + (history ? 'captures' : 'links')}
              disabled={!count}
              change={{ action, token, range, ids: batch.map((r) => r.id) }}
              onDone={reset}
              description={
                history
                  ? 'Assign the matching captures in these filtered results to their historical owners. No live collection or compliance settings change.'
                  : 'Apply ' +
                    batch.length +
                    ' eligible links across all filtered pages and create ' +
                    newCount +
                    ' standalone managed devices. Review rows will be skipped.'
              }
            />
          </div>
        )}
      </div>
      <nav className="flex flex-wrap gap-4 border-b">
        {(history
          ? ['All', 'Ready', 'Review']
          : ['All', 'Ready', 'Create', 'Review', 'Linked']
        ).map((v) => (
          <button
            key={v}
            aria-pressed={status === v}
            className={
              'cursor-pointer border-b-2 py-2 ' +
              (status === v ? 'border-primary text-primary' : 'border-transparent text-subtle')
            }
            onClick={() => {
              filter(v)
              reset()
            }}
          >
            {v} · {v === 'All' ? rows.length : rows.filter((r) => r.status === v).length}
          </button>
        ))}
      </nav>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-xs">
          <thead className="bg-muted text-subtle">
            <tr>
              {[
                'Source',
                'Identity',
                history ? 'Capture range (Jakarta)' : 'Observed serial',
                'Decision',
                'Managed device',
                ...(admin ? ['Review'] : []),
              ].map((v) => (
                <th className="px-4 py-3" key={v}>
                  {v}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {visible.slice(offset, offset + 50).map((r) => {
              const target = r.owner && byId.get(r.owner)
              const linked = 'linked' in r && r.linked
              const canChoose = !linked && ('count' in r || (!r.asset && !r.stack && !r.conflict))
              const ready = r.status === 'Ready' || r.status === 'Create'
              return (
                <tr key={r.id} className="align-top hover:bg-muted/40">
                  <td className="px-4 py-3">
                    {r.kind}
                    {'site' in r && <p>{r.site}</p>}
                  </td>
                  <td className="px-4 py-3">
                    <strong>{r.name || 'Unnamed'}</strong>
                    <p className="font-mono text-subtle">{r.ip || 'No address'}</p>
                  </td>
                  <td className="px-4 py-3">
                    {'count' in r ? (
                      <>
                        {r.first.slice(0, 10)} – {r.last.slice(0, 10)}
                        <p>{r.count} captures</p>
                      </>
                    ) : (
                      r.serial || '—'
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <strong
                      className={
                        r.status === 'Review' ? 'text-(--warning-text)' : 'text-foreground'
                      }
                    >
                      {r.status}
                    </strong>
                    <p className="max-w-64 text-subtle">{r.basis}</p>
                  </td>
                  <td className="px-4 py-3">
                    {target ? (
                      <Link className={link} href={'/inventory/managed/' + target.id}>
                        {target.name} · {target.ip || target.id}
                      </Link>
                    ) : r.status === 'Create' ? (
                      'New · ' + r.name
                    ) : (
                      '—'
                    )}
                  </td>
                  {admin && (
                    <td className="px-4 py-3">
                      {active !== r.id ? (
                        <button
                          className={link + ' cursor-pointer'}
                          onClick={() => {
                            setActive(r.id)
                            choose('')
                          }}
                        >
                          Review
                        </button>
                      ) : (
                        <div className="grid min-w-52 gap-2">
                          {canChoose && (
                            <select
                              aria-label="Assign to managed device"
                              className={select}
                              onChange={(e) => choose(e.target.value)}
                              value={owner}
                            >
                              <option value="">
                                {ready ? 'Use proposal' : 'Choose managed device'}
                              </option>
                              {choices
                                .filter((m) => history || m.status !== 'DECOMMISSIONED')
                                .map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.name} · {m.ip || m.id}
                                  </option>
                                ))}
                            </select>
                          )}
                          {linked || ready || canChoose ? (
                            <Review
                              disabled={!ready && !linked && !owner}
                              title={linked ? 'Unlink evidence' : 'Apply decision'}
                              description={
                                linked
                                  ? 'Remove this managed link. Original hardware links and historical captures remain.'
                                  : ('count' in r ? r.count + ' captures for ' : '') +
                                    r.name +
                                    ' → ' +
                                    (byId.get(owner || r.owner || '')?.name || 'New managed device')
                              }
                              onDone={reset}
                              change={
                                linked
                                  ? { action: 'unlink', token, id: r.id }
                                  : { action, token, range, ids: [r.id], owner: owner || undefined }
                              }
                            />
                          ) : (
                            <Link
                              className={link}
                              href={
                                '/inventory/discovered?kind=' +
                                (r.kind === 'LEGACY' ? 'LEGACY' : 'ACI') +
                                '&q=' +
                                encodeURIComponent(r.name)
                              }
                            >
                              Check hardware link
                            </Link>
                          )}
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
        {!visible.length && <p className="p-8 text-center text-subtle">No matching records.</p>}
      </div>
      {pages(offset, page, visible.length)}
    </div>
  )
}

export function Health({ issues }: { issues: ReturnType<typeof health> }) {
  const [category, filter] = useState('All'),
    [offset, page] = useState(0)
  const rows = issues.filter((i) => category === 'All' || i.category === category)
  return (
    <div className="space-y-5">
      <nav className="flex flex-wrap gap-2">
        {['All', ...new Set(issues.map((i) => i.category))].map((c) => (
          <Button
            key={c}
            size="sm"
            variant={category === c ? 'default' : 'outline'}
            onClick={() => {
              filter(c)
              page(0)
            }}
          >
            {c} · {c === 'All' ? issues.length : issues.filter((i) => i.category === c).length}
          </Button>
        ))}
      </nav>
      <p className="text-subtle">
        Coverage reflects active source links. Spare equipment does not need a management address.
      </p>
      <div className="divide-y rounded-lg border">
        {rows.slice(offset, offset + 50).map((i, n) => (
          <div className="grid gap-2 px-4 py-3 md:grid-cols-[8rem_1fr_2fr]" key={n}>
            <span className="text-xs text-subtle">{i.category}</span>
            <Link href={i.href} className={link}>
              {i.name}
            </Link>
            <span>{i.detail}</span>
          </div>
        ))}
        {!rows.length && <p className="p-6 text-subtle">No issues found.</p>}
      </div>
      {pages(offset, page, rows.length)}
    </div>
  )
}
