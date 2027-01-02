'use client'
import { useState, useRef, type ReactNode } from 'react'
import Link from 'next/link'
import { IconArrowRight, IconPlus, IconDownload, IconUpload } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, SELECT_CLS, DENSE_TABLE_HEAD_CLS, TABLE_SCROLL_CLS } from '@/lib/ui-classes'
import {
  sections,
  directories,
  type DirectoryView,
  type Section,
  type Entity,
} from '@/lib/inventory/foundation/fields'
import type { history, readiness, Registry } from '@/lib/inventory/foundation/registry'
import { csv, parseRegistration } from '@/lib/inventory/foundation/csv'
import { toast } from 'sonner'
import { Editor } from './editor'

type Props = {
  sourcePanel?: ReactNode
  section: Section
  view?: DirectoryView
  data: Registry
  id?: string
  admin: boolean
  user: string
  plan: Awaited<ReturnType<typeof readiness>> | null
  changes: Awaited<ReturnType<typeof history>> | null
  q: string
  filter: string
}
const link = 'text-primary hover:underline font-medium'
const labels = { assets: 'asset', sites: 'site', catalog: 'model', managed: 'device' }
const nice = (s: string) =>
  s === 'RMA'
    ? s
    : s
        .replaceAll('_', ' ')
        .toLowerCase()
        .replace(/^./, (l) => l.toUpperCase())
const time = (s: string) =>
  new Date(s.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')).toLocaleString('en-GB', {
    timeZone: 'Asia/Jakarta',
    timeZoneName: 'short',
  })
function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className={TABLE_SCROLL_CLS + ' rounded-lg border bg-card'}>
      <table className="w-full text-left text-xs whitespace-nowrap">
        <thead>
          <tr>
            {head.map((v, i) => (
              <th className={DENSE_TABLE_HEAD_CLS} key={i}>
                {v}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y [&_td]:px-4 [&_td]:py-3 [&_tr:hover]:bg-muted/50">
          {children}
        </tbody>
      </table>
    </div>
  )
}
function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed px-5 py-10 text-center text-sm text-subtle">
      {children}
    </p>
  )
}
function History({ changes, data }: { changes: NonNullable<Props['changes']>; data: Registry }) {
  const names = new Map(
    [
      ...data.assets.map((a) => ({ id: a.id, name: a.number + ' · ' + a.name })),
      ...data.managed,
      ...data.sites,
      ...data.racks,
      ...data.catalog.map((m) => ({ id: m.id, name: m.model })),
    ].map((a) => [a.id, a.name]),
  )
  function display(v: unknown) {
    return v == null ? '—' : (names.get(String(v)) ?? String(v))
  }
  return (
    <>
      {!!changes.periods.length && (
        <>
          <h2 className="font-serif text-lg">Hostname and address history</h2>
          <Table head={['Hostname', 'Management IP', 'Zone', 'From', 'Until']}>
            {changes.periods.map((p, i) => (
              <tr key={i}>
                <td>{p.name}</td>
                <td>{p.ip ?? '—'}</td>
                <td>{data.zones.find((z) => z.id === p.zone)?.name ?? p.zone}</td>
                <td>{time(p.started)}</td>
                <td>{p.ended ? time(p.ended) : 'Current'}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
      {!!changes.assignments.length && (
        <>
          <h2 className="font-serif text-lg">Hardware assignment history</h2>
          <Table head={['Managed device', 'Physical asset', 'Member', 'From', 'Until']}>
            {changes.assignments.map((a, i) => (
              <tr key={i}>
                <td>
                  <Link className={link} href={'/inventory/managed/' + a.managed}>
                    {display(a.managed)}
                  </Link>
                </td>
                <td>
                  <Link className={link} href={'/inventory/assets/' + a.asset}>
                    {display(a.asset)}
                  </Link>
                </td>
                <td>{a.member}</td>
                <td>{time(a.started)}</td>
                <td>{a.ended ? time(a.ended) : 'Current'}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
      <h2 className="font-serif text-lg">Recent activity</h2>
      {changes.events.length ? (
        <div className="divide-y rounded-lg border bg-card">
          {changes.events.map((e, i) => {
            const keys = Object.keys(e.after ?? e.before ?? {}).filter(
              (k) => k !== 'id' && JSON.stringify(e.before?.[k]) !== JSON.stringify(e.after?.[k]),
            )
            return (
              <details key={i} className="p-3 text-xs">
                <summary className="cursor-pointer">
                  <span className="ml-2 font-medium">
                    {display(e.target)} ·{' '}
                    {e.entity === 'assignment'
                      ? (e.before ? 'Detached ' : 'Assigned ') + display(e.after?.asset)
                      : !e.before
                        ? 'Created'
                        : !e.after
                          ? 'Removed'
                          : keys.join(', ')}
                  </span>
                  <span className="ml-3 text-subtle">
                    {time(e.at)} · {e.actor}
                  </span>
                </summary>
                <div className="mt-3 space-y-1 pl-5 break-words">
                  <p>{[e.source, e.ticket, e.reason].filter(Boolean).join(' · ')}</p>
                  {keys.map((k) => (
                    <div key={k} className="grid grid-cols-[1fr_2fr_2fr] gap-3">
                      <span className="text-subtle">{k}</span>
                      <span>{display(e.before?.[k])}</span>
                      <span>→ {display(e.after?.[k])}</span>
                    </div>
                  ))}
                </div>
              </details>
            )
          })}
        </div>
      ) : (
        <Empty>Changes will appear here when a record is updated.</Empty>
      )}
    </>
  )
}
function Overview({ data, changes, admin }: Props) {
  const { assets, managed, sites } = data
  const active = managed.filter((m) => m.status !== 'DECOMMISSIONED')
  const counts = new Map<string, number>()
  const totals = new Map<string, number>()
  for (const a of assets) {
    counts.set(a.status, (counts.get(a.status) ?? 0) + 1)
    if (a.site) totals.set(a.site, (totals.get(a.site) ?? 0) + 1)
  }
  const ordered = [...sites].sort((a, b) => (totals.get(b.id) ?? 0) - (totals.get(a.id) ?? 0))
  const issues: [string, number, string][] = [
    ['Unmapped devices', active.filter((m) => !m.members.length).length, 'unmapped'],
    ['Unknown location', assets.filter((a) => !a.site).length, 'assets?filter=Unknown+site'],
    ['Unverified serial', assets.filter((a) => !a.serial).length, 'assets?filter=Unverified'],
    ['Model missing', assets.filter((a) => !a.model).length, 'assets?filter=Missing+model'],
  ]
  return (
    <>
      <div className="grid grid-cols-2 divide-x divide-y rounded-xl border bg-card sm:grid-cols-4 sm:divide-y-0">
        {(
          [
            ['Physical assets', assets.length, 'assets'],
            ['Managed devices', active.length, 'managed'],
            ['Spares', counts.get('SPARE') ?? 0, 'spares'],
            ['Sites', sites.length, 'sites'],
          ] as const
        ).map(([title, n, to]) => (
          <Link key={title} href={'/inventory/' + to} className="group p-5 hover:bg-muted/50">
            <div className="flex items-center justify-between text-xs text-subtle">
              {title}
              <IconArrowRight size={14} />
            </div>
            <div className="mt-3 font-serif text-3xl tabular-nums">{n.toLocaleString('en-GB')}</div>
          </Link>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <div className="space-y-3">
          <h2 className="font-serif text-lg">Assets by site</h2>
          {ordered.length ? (
            <div className="divide-y rounded-lg border bg-card">
              {ordered.slice(0, 8).map((s) => (
                <Link
                  key={s.id}
                  href={'/inventory/sites/' + s.id}
                  className="grid grid-cols-[minmax(0,1fr)_1fr_3rem] items-center gap-4 px-4 py-3 text-xs hover:bg-muted"
                >
                  <div className="truncate font-medium">
                    {s.name}
                    <div className="mt-1 text-subtle">{s.classification}</div>
                  </div>
                  <div className="h-2 overflow-hidden rounded-sm bg-muted">
                    <div
                      className="h-full bg-primary/70"
                      style={{
                        width:
                          (100 * (totals.get(s.id) ?? 0)) /
                            Math.max(1, totals.get(ordered[0].id) ?? 0) +
                          '%',
                      }}
                    />
                  </div>
                  <span className="text-right tabular-nums">{totals.get(s.id) ?? 0}</span>
                </Link>
              ))}
            </div>
          ) : (
            <Empty>
              <Link className={link} href="/inventory/sites">
                Open Sites
              </Link>{' '}
              to register a location.
            </Empty>
          )}
        </div>
        <div className="space-y-3">
          <h2 className="font-serif text-lg">Records to review</h2>
          <div className="divide-y rounded-lg border bg-card">
            {issues.map(([label, count, path]) => (
              <Link
                className="flex justify-between p-4 text-xs hover:bg-muted"
                key={label}
                href={'/inventory/' + path}
              >
                {label}
                <strong>{count}</strong>
              </Link>
            ))}
            {admin && (
              <Link className={'block p-4 text-xs ' + link} href="/inventory/migration">
                Review migration readiness →
              </Link>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {Array.from(counts).map(([status, n]) => (
              <Link
                key={status}
                className="rounded-md bg-muted px-3 py-2 text-xs"
                href={'/inventory/assets?filter=' + status}
              >
                {nice(status)} · {n}
              </Link>
            ))}
          </div>
        </div>
      </div>
      {changes && (
        <History data={data} changes={{ ...changes, events: changes.events.slice(0, 6) }} />
      )}
    </>
  )
}
function Migration({ plan, data }: { plan: NonNullable<Props['plan']>; data: Registry }) {
  const [confirm, ask] = useState(false)
  const [review, setReview] = useState(false)
  const ready = plan.proposals.filter((p) => !p.reason).length
  const names = new Map(data.assets.map((a) => [a.id, a.number]))
  const sites = new Map(data.sites.map((s) => [s.id, s.name]))
  return (
    <>
      <p className="max-w-3xl text-subtle">
        <Link className={link} href="/inventory/discovered">
          Next · Review collection links and historical backups →
        </Link>
        <br />
        Create managed identities from existing equipment. This step preserves original asset IDs,
        rack placements and stack membership. Collection settings stay unchanged.
      </p>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <strong>{ready} ready</strong>
        <span>{plan.proposals.length - ready} to review</span>
        <span>{plan.mapped} mapped</span>
        <span>{plan.physicalOnly} physical only</span>
        <span>{plan.missingSite} assets without sites</span>
        <Button className="ml-auto" disabled={!ready} onClick={() => ask(true)}>
          Create {ready} ready devices
        </Button>
      </div>
      <label className="flex gap-2 text-xs">
        <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
        Only show issues
      </label>
      {plan.proposals.length ? (
        <Table head={['Candidate', 'Site', 'IP address', 'Hardware', 'Decision']}>
          {plan.proposals
            .filter((p) => !review || p.reason)
            .map((p) => (
              <tr key={p.members[0].asset}>
                <td>
                  {p.name}
                  <div className="text-subtle">{p.kind}</div>
                </td>
                <td>{sites.get(p.site ?? '') ?? 'Unknown'}</td>
                <td>{p.ip ?? '—'}</td>
                <td>
                  {p.members.map((m) => (
                    <Link
                      key={m.asset}
                      className={'mr-2 ' + link}
                      href={'/inventory/assets/' + m.asset}
                    >
                      {names.get(m.asset)}
                    </Link>
                  ))}
                </td>
                <td>{p.reason || 'Ready'}</td>
              </tr>
            ))}
        </Table>
      ) : (
        <Empty>
          No remaining candidates. Assets without operational details can be assigned from Managed
          Devices.
        </Empty>
      )}
      {confirm && (
        <Editor data={data} entity="adopt" close={() => ask(false)} proposal={plan.token}>
          Create {ready} managed devices and their current hardware assignments? Records with
          conflicts will remain unchanged.
        </Editor>
      )}
    </>
  )
}

type Row = { id: string; name: string; fields: Record<string, string>; tags: string[] }
function directory(data: Registry, entity: Entity) {
  const sites = new Map(data.sites.map((s) => [s.id, s.name]))
  const racks = new Map(data.racks.map((r) => [r.id, r.name]))
  const managed = new Map(data.managed.map((m) => [m.id, m.name]))
  const stats = new Map<string, number>()
  for (const a of data.assets) if (a.site) stats.set(a.site, (stats.get(a.site) ?? 0) + 1)
  const text = (s: string | null) => s || '—'
  const rows: Row[] = data[entity].map((r): Row => {
    if ('number' in r)
      return {
        id: r.id,
        name: r.number,
        fields: {
          Label: r.name,
          Type: r.kind,
          Status: nice(r.status),
          Site: sites.get(r.site ?? '') ?? 'Unknown',
          Rack: racks.get(r.rack ?? '') ?? '—',
          Serial: r.serial || 'Unverified',
          Vendor: r.vendor,
          Model: text(r.model),
          'Asset tag': text(r.tag),
          Location: text(r.location),
          'Managed device': managed.get(r.managed ?? '') ?? '—',
        },
        tags: [
          r.status,
          r.kind,
          !r.serial ? 'Unverified' : '',
          !r.site ? 'Unknown site' : '',
          !r.rack ? 'Unplaced' : '',
          !r.model ? 'Missing model' : '',
          r.site ?? '',
        ],
      }
    if ('members' in r)
      return {
        id: r.id,
        name: r.name,
        fields: {
          'Management IP': text(r.ip),
          Platform: text(r.platform),
          Type: r.kind,
          Site: sites.get(r.site ?? '') ?? 'Unknown',
          Status: nice(r.status),
          Hardware: r.members.length ? String(r.members.length) : 'Unmapped',
          Zone: data.zones.find((z) => z.id === r.zone)?.name ?? r.zone,
        },
        tags: [r.kind, r.status, !r.members.length ? 'Unmapped' : '', r.site ?? ''],
      }
    if ('classification' in r)
      return {
        id: r.id,
        name: r.name,
        fields: {
          Code: text(r.code),
          Type: r.classification,
          Region: text(r.region),
          City: text(r.city),
          Assets: String(stats.get(r.id) ?? 0),
          Address: text(r.address),
        },
        tags: [r.classification],
      }
    return {
      id: r.id,
      name: r.model,
      fields: {
        Vendor: r.vendor,
        Type: r.kind,
        Family: text(r.family),
        Height: r.height + 'U',
        Stackable: r.stackable ? 'Yes' : 'No',
        Aliases: text(r.aliases.join(', ')),
      },
      tags: [r.kind],
    }
  })
  return rows
}

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Directory({
  data,
  admin,
  user,
  entity,
  view,
  q,
  filter,
}: {
  data: Registry
  admin: boolean
  user: string
  entity: Entity
  view?: DirectoryView
  q: string
  filter: string
}) {
  const items = data[entity]
  const scope = view && directories[view]
  const rows = directory(data, entity).filter((row) => !scope || row.tags.includes(scope.tag))
  const input = useRef<HTMLInputElement>(null)
  const [query, search] = useState(q)
  const filterIsSite = data.sites.some((s) => s.id === filter)
  const [locationFilter, byLocation] = useState(filterIsSite ? filter : '')
  const [tag, byTag] = useState(filterIsSite ? '' : filter)
  const [offset, page] = useState(0)
  const [hidden, hide] = useState<string[]>([])
  const [selected, select] = useState<string[]>([])
  const [action, open] = useState<Entity | 'type' | 'move' | 'import' | null>(null)
  const [batch, prepare] = useState<Record<string, unknown>[]>([])
  const key = 'inventory.views.' + user + '.' + (view ?? entity)
  const [views, saveViews] = useState<
    Record<string, { query: string; tag: string; locationFilter?: string; hidden: string[] }>
  >({})
  const [viewName, nameView] = useState('')
  const [show, settings] = useState(false)
  function updateViews(next: typeof views) {
    try {
      localStorage.setItem(key, JSON.stringify(next))
      saveViews(next)
    } catch {
      toast.error('Browser storage unavailable')
    }
  }
  const visible = rows.filter(
    (r) =>
      (entity !== 'managed' || tag === 'DECOMMISSIONED' || !r.tags.includes('DECOMMISSIONED')) &&
      (!tag || r.tags.includes(tag)) &&
      (!locationFilter || r.tags.includes(locationFilter)) &&
      [r.name, ...Object.values(r.fields)]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const filtered = new Set(visible.map((v) => v.id))
  const start = offset >= visible.length ? 0 : offset
  const columns = Object.keys(rows[0]?.fields ?? {})
  const active = columns.filter((c) => !hidden.includes(c))
  const reset = () => {
    page(0)
    select([])
  }
  const filters = [...new Set(rows.flatMap((r) => r.tags).filter(Boolean))]
  const siteNames = new Map(data.sites.map((s) => [s.id, s.name]))
  const movable = entity === 'assets' && admin
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full md:max-w-xs">
          <input
            type="search"
            aria-label="Search records"
            className={INPUT_CLS}
            placeholder={'Search ' + sections[entity].toLowerCase()}
            value={query}
            onChange={(e) => {
              reset()
              search(e.target.value)
            }}
          />
        </div>
        <div>
          <select
            aria-label="Filter records"
            className={SELECT_CLS + ' max-w-52'}
            value={tag}
            onChange={(e) => {
              reset()
              byTag(e.target.value)
            }}
          >
            <option value="">{entity === 'managed' ? 'Current devices' : 'All records'}</option>
            {[...new Set([...filters, tag])]
              .filter((f) => f && !siteNames.has(f) && f !== scope?.tag)
              .map((f) => (
                <option key={f} value={f}>
                  {siteNames.get(f) ?? (f.includes('_') ? nice(f) : f)}
                </option>
              ))}
          </select>
        </div>
        {(entity === 'assets' || entity === 'managed') && (
          <div>
            <select
              className={SELECT_CLS + ' max-w-52'}
              aria-label="Filter by site"
              value={locationFilter}
              onChange={(e) => {
                reset()
                byLocation(e.target.value)
              }}
            >
              <option value="">All sites</option>
              {data.sites.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <Button
          variant="outline"
          onClick={() => {
            try {
              saveViews(JSON.parse(localStorage.getItem(key) ?? '{}'))
            } catch {
              saveViews({})
            }
            settings(!show)
          }}
        >
          Views & columns
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            download(
              entity,
              csv(
                entity,
                items.filter((r) => filtered.has(r.id)),
                data,
              ),
            )
          }
        >
          <IconDownload />
          Export
        </Button>
        {admin && (
          <>
            <input
              hidden
              ref={input}
              type="file"
              accept=".csv"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                try {
                  prepare(parseRegistration(entity, await file.text(), data))
                  open('import')
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Invalid file')
                }
              }}
            />
            <Button variant="outline" onClick={() => input.current?.click()}>
              <IconUpload />
              Import CSV
            </Button>
            <Button
              variant="ghost"
              onClick={() => download(entity + '-template', csv(entity, [], data))}
            >
              Template
            </Button>
            {entity === 'sites' && (
              <Button variant="outline" onClick={() => open('type')}>
                Add site type
              </Button>
            )}
            {entity !== 'managed' && view !== 'spares' && (
              <Button className="ml-auto" onClick={() => open(entity)}>
                <IconPlus />
                Add {view === 'transceivers' ? 'transceiver' : labels[entity]}
              </Button>
            )}
          </>
        )}
      </div>
      {show && (
        <div className="space-y-4 rounded-lg border p-4 text-xs">
          <div className="flex flex-wrap gap-4">
            {columns.map((c) => (
              <label key={c} className="flex gap-1">
                <input
                  type="checkbox"
                  checked={active.includes(c)}
                  onChange={() =>
                    hide(active.includes(c) ? [...hidden, c] : hidden.filter((x) => x !== c))
                  }
                />
                {c}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div>
              <input
                className={INPUT_CLS}
                value={viewName}
                placeholder="View name"
                aria-label="View name"
                onChange={(e) => nameView(e.target.value)}
              />
            </div>
            <Button
              disabled={!viewName.trim()}
              onClick={() => {
                updateViews({ ...views, [viewName.trim()]: { query, tag, locationFilter, hidden } })
                nameView('')
              }}
            >
              Save on this browser
            </Button>
            {Object.entries(views).map(([n, v]) => (
              <div className="flex" key={n}>
                <Button
                  variant="secondary"
                  onClick={() => {
                    reset()
                    search(v.query)
                    byTag(v.tag)
                    byLocation(v.locationFilter ?? '')
                    hide(v.hidden)
                  }}
                >
                  {n}
                </Button>
                <Button
                  variant="ghost"
                  aria-label={'Delete view ' + n}
                  onClick={() => {
                    const next = { ...views }
                    delete next[n]
                    updateViews(next)
                  }}
                >
                  ×
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs text-subtle">
        <span>{visible.length} records</span>
        {movable && !!selected.length && (
          <>
            <span>{selected.length} selected</span>
            <Button size="sm" onClick={() => open('move')}>
              Move assets
            </Button>
          </>
        )}
        {visible.length > 50 && (
          <>
            <span className="ml-auto">
              {start + 1}–{Math.min(start + 50, visible.length)}
            </span>
            <Button variant="outline" size="sm" disabled={!start} onClick={() => page(start - 50)}>
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={start + 50 >= visible.length}
              onClick={() => page(start + 50)}
            >
              Next
            </Button>
          </>
        )}
      </div>
      {visible.length ? (
        <Table
          head={[
            ...(movable
              ? [
                  <input
                    key="all"
                    type="checkbox"
                    aria-label="Select all matching assets across pages"
                    title="Select all matching assets across pages"
                    checked={selected.length === visible.length}
                    onChange={(e) => select(e.target.checked ? [...filtered] : [])}
                  />,
                ]
              : []),
            entity === 'assets' ? 'Asset number' : entity === 'catalog' ? 'Model' : 'Name',
            ...active,
          ]}
        >
          {visible.slice(start, start + 50).map((r) => (
            <tr key={r.id}>
              {movable && (
                <td>
                  <input
                    type="checkbox"
                    aria-label={'Select ' + r.name}
                    checked={selected.includes(r.id)}
                    onChange={(e) =>
                      select(
                        e.target.checked ? [...selected, r.id] : selected.filter((x) => x !== r.id),
                      )
                    }
                  />
                </td>
              )}
              <td>
                <Link className={link} href={'/inventory/' + entity + '/' + r.id}>
                  {r.name}
                </Link>
              </td>
              {active.map((c) => (
                <td key={c}>{r.fields[c]}</td>
              ))}
            </tr>
          ))}
        </Table>
      ) : (
        <Empty>{rows.length ? 'No records match these filters.' : 'No records yet.'}</Empty>
      )}
      {action && (
        <Editor
          data={data}
          ids={selected}
          entity={action}
          defaultKind={view === 'transceivers' ? 'Transceiver' : undefined}
          rows={batch}
          close={() => {
            open(null)
            select([])
          }}
        >
          {action === 'import' && (
            <>
              <p>
                Register {batch.length} new records. Existing records will not be overwritten.{' '}
                {entity === 'managed' && 'Hardware can be assigned after registration.'}
              </p>
              <div className="max-h-44 overflow-auto">
                {batch.map((r, i) => (
                  <p className="text-xs" key={i}>
                    {i + 1}.{' '}
                    {[r.name, r.vendor, r.model, r.serial, r.ip, siteNames.get(String(r.site))]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ))}
              </div>
            </>
          )}
          {action === 'move' && (
            <p className="max-h-32 overflow-auto text-xs">
              {data.assets
                .filter((a) => selected.includes(a.id))
                .map((a) => a.number + ' · ' + a.name)
                .join(', ')}
            </p>
          )}
        </Editor>
      )}
    </>
  )
}
function Detail({
  data,
  entity,
  id,
  changes,
  admin,
}: {
  data: Registry
  entity: Entity
  id: string
  changes: Props['changes']
  admin: boolean
}) {
  const [editing, edit] = useState(false)
  const row = directory(data, entity).find((r) => r.id === id)!
  const item = data[entity].find((r) => r.id === id)!
  const hardware = data.assets.filter((a) =>
    entity === 'managed'
      ? a.managed === id
      : entity === 'sites'
        ? a.site === id
        : 'aliases' in item &&
          a.vendor.toLowerCase() === item.vendor.toLowerCase() &&
          [item.model, ...item.aliases].some((m) => m.toLowerCase() === a.model.toLowerCase()),
  )
  const extra: Record<string, string> = {}
  if ('number' in item) {
    extra['Rack position'] = item.position ? 'U' + item.position : '—'
    extra.Height = item.height + 'U'
    extra.Notes = item.notes || '—'
  }
  if ('latitude' in item)
    extra.Coordinates = [item.latitude, item.longitude].filter((v) => v !== null).join(', ') || '—'
  const site = 'site' in item ? item.site : null
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Link href={'/inventory/' + entity} className={link}>
          ← {sections[entity]}
        </Link>
        {'number' in item && (
          <>
            <Link className={link} href={'/backups?owner=' + encodeURIComponent(item.stack ?? id)}>
              Backups
            </Link>
            {item.managed && (
              <Link className={link} href={'/inventory/managed/' + item.managed}>
                Managed device
              </Link>
            )}
          </>
        )}
        {'members' in item && (
          <>
            <Link className={link} href={'/backups?owner=managed:' + encodeURIComponent(id)}>
              Backup history
            </Link>
            <Link
              className={link}
              href={'/inventory/compliance?q=' + encodeURIComponent(item.name)}
            >
              Compliance
            </Link>
            {admin && (
              <Link className={link} href={'/inventory/review?managed=' + id}>
                Replace hardware
              </Link>
            )}
          </>
        )}
        {site && (
          <Link href={'/inventory/sites/' + site} className={link}>
            Open site
          </Link>
        )}
        {'latitude' in item && (
          <>
            <Link className={link} href={'/inventory/racks?siteId=' + id}>
              Racks ({data.racks.filter((r) => r.site === id).length})
            </Link>
            <Link className={link} href={'/inventory/managed?filter=' + id}>
              Managed devices (
              {data.managed.filter((m) => m.site === id && m.status !== 'DECOMMISSIONED').length})
            </Link>
          </>
        )}
        {admin && row.fields.Status !== 'Decommissioned' && (
          <Button className="ml-auto" onClick={() => edit(true)}>
            Edit {labels[entity]}
          </Button>
        )}
      </div>
      <section className="rounded-lg border bg-card p-5">
        <h2 className="mb-5 font-serif text-xl">{row.name}</h2>
        <dl className="grid grid-cols-2 gap-5 md:grid-cols-4">
          {Object.entries({ ...row.fields, ...extra }).map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-subtle">{k}</dt>
              <dd className="mt-1 break-words">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
      {entity !== 'assets' && (
        <>
          <h2 className="font-serif text-lg">Physical assets · {hardware.length}</h2>
          {hardware.length ? (
            <Table head={['Asset', 'Label', 'Serial', 'Status', 'Member', 'Placement']}>
              {hardware.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link href={'/inventory/assets/' + a.id} className={link}>
                      {a.number}
                    </Link>
                  </td>
                  <td>{a.name}</td>
                  <td>{a.serial || 'Unverified'}</td>
                  <td>{nice(a.status)}</td>
                  <td>
                    {'members' in item ? item.members.find((m) => m.asset === a.id)?.member : '—'}
                  </td>
                  <td>
                    {[
                      data.racks.find((r) => r.id === a.rack)?.name,
                      a.position && 'U' + a.position,
                      a.location,
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'Unplaced'}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty>No hardware assigned.</Empty>
          )}
        </>
      )}
      {changes && <History changes={changes} data={data} />}
      {editing && <Editor id={id} entity={entity} data={data} close={() => edit(false)} />}
    </>
  )
}
export function Workspace(props: Props) {
  const { section, view, id, data, changes, admin, plan } = props
  const [register, setRegister] = useState(false)
  const canRegister =
    admin &&
    !id &&
    (section === 'overview' ||
      section === 'managed' ||
      (section === 'assets' && view !== 'transceivers'))
  const mode =
    view === 'stacks'
      ? 'stack'
      : view === 'unmapped'
        ? 'unidentified'
        : view === 'spares'
          ? 'spare'
          : 'operational'
  return (
    <div className="min-w-0 text-sm">
      <header className="flex h-16 items-center justify-between border-b px-4 md:px-8">
        <h1 className="font-serif text-[18px] font-semibold">
          {view
            ? directories[view].title
            : section === 'overview'
              ? 'Inventory overview'
              : sections[section]}
        </h1>
        {canRegister && (
          <Button onClick={() => setRegister(true)}>
            <IconPlus />
            {mode === 'spare' ? 'Add spare' : mode === 'stack' ? 'Add stack' : 'Add device'}
          </Button>
        )}
      </header>
      {canRegister && register && (
        <Editor entity="register" data={data} initialMode={mode} close={() => setRegister(false)} />
      )}
      <div className="space-y-5 px-4 py-5 md:px-8">
        {section === 'overview' ? (
          <Overview {...props} />
        ) : section === 'activity' ? (
          changes && <History changes={changes} data={data} />
        ) : section === 'migration' ? (
          plan && <Migration plan={plan} data={data} />
        ) : id ? (
          <>
            <Detail {...{ entity: section, id, admin, data, changes }} />
            {props.sourcePanel}
            {changes?.observations?.length ? (
              <section className="space-y-2 rounded-lg border p-4">
                <h2 className="font-semibold">Recent Legacy observations</h2>
                {changes.observations.map((o, i) => (
                  <p key={i}>
                    {time(o.at)} · {o.feature} · {o.samples} samples ·{' '}
                    {o.hardware || 'Hardware unknown'}
                  </p>
                ))}
              </section>
            ) : null}
            {changes?.links?.length ? (
              <section className="space-y-2 rounded-lg border p-4">
                <h2 className="font-semibold">Collection links</h2>
                {changes.links.map((r) => (
                  <p key={r.kind + r.ref}>
                    {r.kind} ·{' '}
                    {r.kind === 'LEGACY' ? (
                      <Link
                        className={link}
                        href={'/legacy/devices?selected=' + encodeURIComponent(r.ref)}
                      >
                        {r.name}
                      </Link>
                    ) : (
                      r.name
                    )}{' '}
                    · {r.basis}
                  </p>
                ))}
              </section>
            ) : null}
          </>
        ) : (
          <Directory {...props} entity={section} />
        )}
      </div>
    </div>
  )
}
