'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { inventoryMatches } from '@/lib/backups/matching'
import { INPUT_CLS } from '@/lib/ui-classes'
import { api, Empty, Load, Table } from './shared'

type Report = Awaited<ReturnType<typeof inventoryMatches>>
type Row = Report['rows'][number]
type Owner = Report['owners'][number]
const labels = {
  all: 'All',
  ready: 'Ready to link',
  review: 'Needs review',
  unmatched: 'Unmatched',
  linked: 'Linked',
}
type Filter = keyof typeof labels
const pageSize = 40
const endpoint = 'admin/matching'

function ownerDetails(owner: Owner) {
  return owner.addresses
    .map((a) => [owner.stack && a.name, a.ip, a.serial].filter(Boolean).join(' · '))
    .filter(Boolean)
    .join(' / ')
}

function OwnerPicker({
  row,
  owners,
  selected,
  choose,
}: {
  row: Row
  owners: Owner[]
  selected: string | null
  choose: (key: string | null) => void
}) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const choices = owners.filter((owner) =>
    query
      ? (owner.name + ' ' + ownerDetails(owner)).toLowerCase().includes(query)
      : row.candidates.includes(owner.key) || owner.key === row.current,
  )
  return (
    <>
      <input
        className={INPUT_CLS}
        type="search"
        aria-label="Search Inventory"
        placeholder="Search all Inventory by name, IP or serial"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="max-h-[40vh] divide-y overflow-y-auto rounded-lg border">
        {choices.slice(0, 50).map((owner) => (
          <label
            key={owner.key}
            className="flex cursor-pointer items-start gap-3 p-3 hover:bg-muted has-checked:bg-muted"
          >
            <input
              className="mt-1"
              type="radio"
              name="owner"
              checked={selected === owner.key}
              onChange={() => choose(owner.key)}
            />
            <span className="min-w-0 break-words">
              <span className="font-medium">{owner.name}</span>
              {owner.stack && ' (stack)'}
              {owner.key === row.current && ' · Current link'}
              <span className="mt-1 block text-xs text-subtle">{ownerDetails(owner)}</span>
            </span>
          </label>
        ))}
        {!choices.length && (
          <p className="p-3 text-subtle">
            {query
              ? 'No results. Try another name, IP or serial.'
              : 'No suggestions. Search Inventory to choose a device or stack.'}
          </p>
        )}
        {choices.length > 50 && (
          <p className="p-3 text-xs text-subtle">
            Showing the first 50. Refine your search to see more.
          </p>
        )}
      </div>
    </>
  )
}

export function Matching() {
  const [revision, refresh] = useState(0)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [edit, setEdit] = useState<Row | 'bulk' | null>(null)
  const [selected, choose] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  async function save(body: unknown, success: string) {
    setBusy(true)
    try {
      await api(endpoint, body)
      setMessage(success)
      refresh((r) => r + 1)
      setEdit(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update links.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Load<Report> key={revision} path={endpoint}>
      {({ rows, owners, token }) => {
        const byKey = new Map(owners.map((o) => [o.key, o]))
        const counts = { all: rows.length, ready: 0, review: 0, unmatched: 0, linked: 0 }
        for (const row of rows) counts[row.status]++
        const query = search.trim().toLowerCase()
        const visible = rows.filter(
          (r) =>
            (filter === 'all' || r.status === filter) &&
            (!query ||
              [
                r.site,
                r.name,
                r.ip,
                ...(r.current ? [r.current] : r.candidates).map((key) => byKey.get(key)?.name),
              ]
                .join(' ')
                .toLowerCase()
                .includes(query)),
        )
        const start =
          Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1)) * pageSize
        const owner = selected && byKey.get(selected)
        return (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-auto max-w-xl text-sm text-subtle">
                Match imported history to Inventory. New archive devices link automatically when
                their hostname and IP identify one owner without conflicts.
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  setMessage('')
                  refresh((r) => r + 1)
                }}
              >
                Scan for matches
              </Button>
              <Button
                disabled={!counts.ready}
                onClick={() => {
                  setError('')
                  setEdit('bulk')
                }}
              >
                Link all confirmed matches ({counts.ready})
              </Button>
            </div>
            {message && (
              <p role="status" className="text-sm">
                {message}
              </p>
            )}
            {!rows.length ? (
              <Empty title="No imported devices">
                Run an archive import first. Dry runs do not create devices.
              </Empty>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1">
                  {(Object.keys(labels) as Filter[]).map((key) => (
                    <Button
                      key={key}
                      size="sm"
                      aria-pressed={filter === key}
                      variant={filter === key ? 'secondary' : 'ghost'}
                      onClick={() => {
                        setFilter(key)
                        setPage(0)
                      }}
                    >
                      {labels[key]} <span className="text-subtle tabular-nums">{counts[key]}</span>
                    </Button>
                  ))}
                  <div className="ml-auto w-full sm:w-64">
                    <input
                      className={INPUT_CLS}
                      type="search"
                      aria-label="Filter imported devices"
                      placeholder="Filter by site, name or IP"
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value)
                        setPage(0)
                      }}
                    />
                  </div>
                </div>
                {visible.length ? (
                  <Table
                    head={['Imported device', 'Site', 'Match', 'Inventory device or stack', '']}
                  >
                    {visible.slice(start, start + pageSize).map((row) => {
                      const keys = row.current ? [row.current] : row.candidates
                      const target = byKey.get(keys[0])
                      return (
                        <tr key={row.id}>
                          <td>
                            <div className="font-medium">{row.name}</div>
                            <div className="mt-1 text-subtle">{row.ip ?? 'No IP recorded'}</div>
                          </td>
                          <td>{row.site}</td>
                          <td>
                            <div
                              className={
                                row.status === 'review'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : row.status === 'ready'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : ''
                              }
                            >
                              {labels[row.status]}
                            </div>
                            {!row.current && <div className="mt-1 text-subtle">{row.reason}</div>}
                          </td>
                          <td>
                            {keys.length > 1 ? (
                              keys.length + ' possible owners'
                            ) : target ? (
                              <>
                                {target.name}
                                {target.stack && ' (stack)'}
                                <div className="mt-1 max-w-64 truncate text-subtle">
                                  {ownerDetails(target)}
                                </div>
                              </>
                            ) : row.current ? (
                              'Owner unavailable'
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setEdit(row)
                                setError('')
                                choose(row.current ?? (row.status === 'ready' ? keys[0] : null))
                              }}
                            >
                              {row.current
                                ? 'Edit link'
                                : row.status === 'review'
                                  ? 'Review'
                                  : 'Link'}
                            </Button>
                          </td>
                        </tr>
                      )
                    })}
                  </Table>
                ) : (
                  <Empty title="No devices in this view">
                    Try a different status or clear the search.
                  </Empty>
                )}
                {visible.length > pageSize && (
                  <div className="flex items-center justify-end gap-3 text-xs">
                    {start + 1}–{Math.min(start + pageSize, visible.length)} of {visible.length}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!start}
                      onClick={() => setPage(start / pageSize - 1)}
                    >
                      Previous
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={start + pageSize >= visible.length}
                      onClick={() => setPage(start / pageSize + 1)}
                    >
                      Next
                    </Button>
                  </div>
                )}
              </>
            )}
            <Dialog
              open={!!edit}
              onOpenChange={(open) => {
                if (!open && !busy) setEdit(null)
              }}
            >
              {edit && (
                <DialogContent
                  className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
                  showCloseButton={!busy}
                >
                  <DialogHeader>
                    <DialogTitle>
                      {edit === 'bulk'
                        ? 'Link all ' + counts.ready + ' confirmed matches?'
                        : edit.name + ' · ' + edit.site}
                    </DialogTitle>
                    <DialogDescription>
                      {edit === 'bulk'
                        ? 'This links every ready match across all pages and filters. Devices needing review and existing links stay unchanged.'
                        : (edit.ip ?? 'No IP recorded') +
                          ' · ' +
                          edit.reason +
                          '. Changes apply to all history for this imported device.'}
                    </DialogDescription>
                  </DialogHeader>
                  {edit !== 'bulk' && (
                    <>
                      <OwnerPicker row={edit} owners={owners} selected={selected} choose={choose} />
                      {owner && (
                        <p className="text-xs break-words">
                          Selected {owner.stack ? 'stack' : 'device'} · {owner.name} {owner.serial}
                        </p>
                      )}
                    </>
                  )}
                  {error && (
                    <p role="alert" className="text-destructive">
                      {error}
                    </p>
                  )}
                  <DialogFooter>
                    {edit !== 'bulk' && edit.current && (
                      <Button
                        className="mr-auto"
                        variant="destructive"
                        disabled={busy}
                        onClick={() =>
                          save(
                            { action: 'set', id: edit.id, previous: edit.current, owner: null },
                            'Unlinked ' + edit.name + '. Backup history is unchanged.',
                          )
                        }
                      >
                        Unlink
                      </Button>
                    )}
                    <Button variant="outline" disabled={busy} onClick={() => setEdit(null)}>
                      Cancel
                    </Button>
                    {edit === 'bulk' ? (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          save(
                            { action: 'bulk', token },
                            'Linked ' + counts.ready + ' imported devices.',
                          )
                        }
                      >
                        Confirm links
                      </Button>
                    ) : (
                      <Button
                        disabled={busy || !selected || selected === edit.current}
                        onClick={() =>
                          save(
                            { action: 'set', id: edit.id, previous: edit.current, owner: selected },
                            'Updated the Inventory link for ' + edit.name + '.',
                          )
                        }
                      >
                        Save link
                      </Button>
                    )}
                  </DialogFooter>
                </DialogContent>
              )}
            </Dialog>
          </>
        )
      }}
    </Load>
  )
}
