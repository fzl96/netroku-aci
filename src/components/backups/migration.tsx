'use client'

import { useEffect, useState } from 'react'
import { IconRefresh } from '@tabler/icons-react'
import type { migrationStatus } from '@/lib/backups/migration'
import { Button } from '@/components/ui/button'
import { api, date, Empty, Table, size } from './shared'

type Report = Awaited<ReturnType<typeof migrationStatus>>
type Progress = Report['jobs'][number]['progress']
const bytes = (n: number) => (n < 1024 ** 3 ? size(n) : (n / 1024 ** 3).toFixed(2) + ' GB')
const count = (n: number) => n.toLocaleString()
const processed = (p: Progress) => p.imported + p.skipped + p.failed + p.verified
function Current({ job }: { job: Report['jobs'][number] }) {
  const p = job.progress
  const done = processed(p)
  const rate = p.elapsed ? done / p.elapsed : 0
  const minutes = rate ? Math.max(1, Math.ceil((p.total - done) / rate / 60)) : 0
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-serif text-lg">
          {p.source} · {p.mode === 'verify' ? 'Verification' : 'Archive import'}
        </h2>
        <span className="text-xs text-subtle">
          {p.state} · Updated {date(job.updated)}
        </span>
      </div>
      <p className="mt-3 flex flex-wrap justify-between gap-2 text-sm tabular-nums">
        <span>
          {count(done)} of {count(p.total)} files
        </span>
        <span>{[p.day, p.site].filter(Boolean).join(' / ')}</span>
      </p>
      <progress
        aria-label="Files processed"
        className="my-3 h-2 w-full accent-primary"
        max={Math.max(1, p.total)}
        value={done}
      />
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs tabular-nums">
        <span>{count(p.imported)} imported</span>
        <span>{count(p.skipped)} skipped</span>
        <span className={p.failed ? 'text-destructive' : ''}>{count(p.failed)} failed</span>
        <span>{count(p.verified)} verified from storage</span>
        <span>
          {rate.toFixed(1)} files/s
          {p.state === 'running' && minutes ? ' · ~' + minutes + ' min left' : ''}
        </span>
      </div>
      {p.mode === 'import' && (
        <div className="mt-4 border-t border-border pt-4 text-xs text-subtle">
          Command and snapshot bytes · {bytes(p.original)} original ·{' '}
          {bytes(Math.max(0, p.original - p.unique))} duplicates avoided · {bytes(p.stored)} stored
          after compression and encryption
        </div>
      )}
    </section>
  )
}
export function Migration() {
  const [data, set] = useState<Report>()
  const [error, fail] = useState(false)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const response = await api<Report>('admin/migration', undefined, controller.signal)
        if (controller.signal.aborted) return
        set(response)
        fail(false)
      } catch {
        if (!controller.signal.aborted) fail(true)
      }
      if (!controller.signal.aborted) timer = setTimeout(load, 10000)
    }
    load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [revision])
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-subtle">
          Run the importer on the archive server. This view refreshes every 10 seconds.
        </p>
        <Button size="sm" variant="outline" onClick={() => refresh((v) => v + 1)}>
          <IconRefresh />
          Refresh
        </Button>
      </div>
      {error && <p role="alert">Migration status unavailable. Retrying automatically.</p>}
      {data &&
        (!data.jobs.length ? (
          <Empty title="No migrations yet">
            Scans and dry runs stay on the archive server. An import or verification will appear
            here.
          </Empty>
        ) : (
          <>
            <Current job={data.jobs[0]} />
            <h3 className="font-medium">Recent runs</h3>
            <Table
              head={[
                'Started',
                'Source',
                'Mode',
                'State',
                'Imported',
                'Skipped',
                'Failed',
                'Verified',
              ]}
            >
              {data.jobs.map(({ id, started, progress: p }) => (
                <tr key={id}>
                  <td>{date(started)}</td>
                  <td>{p.source}</td>
                  <td>{p.mode}</td>
                  <td>{p.state}</td>
                  <td>{count(p.imported)}</td>
                  <td>{count(p.skipped)}</td>
                  <td>{count(p.failed)}</td>
                  <td>{count(p.verified)}</td>
                </tr>
              ))}
            </Table>
          </>
        ))}
      {data && data.conflicts.length > 0 && (
        <>
          <h3 className="font-medium">Device identities to review</h3>
          <p className="text-xs text-subtle">
            These names or addresses overlap within one site. Each identity retains separate
            history.
          </p>
          <Table head={['Site', 'Device', 'Address']}>
            {data.conflicts.map((d) => (
              <tr key={d.id}>
                <td>{d.site}</td>
                <td>{d.name}</td>
                <td>{d.ip ?? 'Unknown'}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </div>
  )
}
