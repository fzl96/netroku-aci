'use client'
import Link from 'next/link'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { IconPlayerPlay } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES,
  type CollectionStatus,
} from '@/lib/legacy/collection/contract'
import { requestLegacyCollection } from './collection-request'
import { LegacyCollectionUpload } from './collection-upload'

const failureLabel = {
  credentials: 'Credentials could not be decrypted',
  connect: 'SSH connection or login failed',
  collect: 'Collection or parsing failed',
  publish: 'App rejected or did not receive the result',
  arp: 'Upload F5 ARP files to collect endpoint IPs',
}

function formatDate(value: string) {
  return new Date(value).toLocaleString()
}

export function LegacyCollectionPanel() {
  const router = useRouter()
  const [status, setStatus] = useState<CollectionStatus | null>(null)
  const [interval, setInterval] = useState<string | null>(null)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState(false)
  const lastFinished = status?.lastRun?.finishedAt

  useEffect(() => {
    let current = true
    let refreshing = false
    let previousFinish = lastFinished
    async function refresh() {
      if (refreshing || document.hidden) return
      refreshing = true
      try {
        const next = await requestLegacyCollection<CollectionStatus>()
        if (!current) return
        const finished = next.lastRun?.finishedAt
        if (finished && finished !== previousFinish && previousFinish !== undefined)
          router.refresh()
        previousFinish = finished ?? ''
        setStatus(next)
        setReadError(false)
      } catch {
        if (current) setReadError(true)
      } finally {
        refreshing = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 10_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      current = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [lastFinished, router])

  async function update(
    action: { action: 'run' } | { action: 'schedule'; enabled: boolean; intervalMinutes: number },
  ) {
    setPending(true)
    setError('')
    try {
      setStatus(await requestLegacyCollection<CollectionStatus>(action))
      if (action.action === 'schedule') {
        setInterval(null)
        setEnabled(null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update collection.')
    } finally {
      setPending(false)
    }
  }

  const last = status?.lastRun
  const scheduleEnabled = enabled ?? status?.enabled ?? false
  const intervalValue = interval ?? String(status?.intervalMinutes ?? '')
  const busy = status?.state === 'running' || status?.state === 'queued'
  const scheduleDirty = interval !== null || enabled !== null

  return (
    <section
      aria-labelledby="legacy-collection-heading"
      className="space-y-4 rounded-2xl border bg-card p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="legacy-collection-heading" className="font-serif text-base font-semibold">
            Legacy collection
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {status ? `${status.managedDevices} enabled devices` : 'Loading collection status…'}
            {status?.state === 'queued' && ' · Run queued'}
            {status?.state === 'running' &&
              (status.startedAt ? ` · Started ${formatDate(status.startedAt)}` : ' · Collecting')}
            {status?.state === 'interrupted' && ' · Worker connection lost'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/inventory/collection?service=legacy"
            className="self-center text-sm font-medium text-primary hover:underline"
          >
            Enroll from Inventory
          </Link>
          <LegacyCollectionUpload
            kind="devices"
            onApplied={(next) => {
              setStatus(next)
              router.refresh()
            }}
          />
          <LegacyCollectionUpload kind="arp" onApplied={setStatus} />
          <Button
            size="sm"
            disabled={!status?.managedDevices || busy || pending}
            onClick={() => void update({ action: 'run' })}
          >
            <IconPlayerPlay aria-hidden /> Run now
          </Button>
        </div>
      </div>
      <div className="grid gap-4 border-t pt-4 lg:grid-cols-2">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            void update({
              action: 'schedule',
              enabled: scheduleEnabled,
              intervalMinutes: Number(intervalValue),
            })
          }}
        >
          <h3 className="text-sm font-medium">Schedule</h3>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex items-center gap-2 self-center text-xs">
              <input
                type="checkbox"
                className="accent-primary"
                checked={scheduleEnabled}
                disabled={!status || pending}
                onChange={(event) => setEnabled(event.target.checked)}
              />
              Automatic collection
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-muted-foreground">Interval in minutes</span>
              <Input
                type="number"
                className="w-24"
                min={MIN_INTERVAL_MINUTES}
                max={MAX_INTERVAL_MINUTES}
                required
                value={intervalValue}
                disabled={!status || pending}
                onChange={(event) => setInterval(event.target.value)}
              />
            </label>
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={!status || pending || !scheduleDirty}
            >
              Save schedule
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {status?.enabled && busy
              ? 'Next run is scheduled after this run finishes.'
              : status?.nextRunAt
                ? `Next run ${formatDate(status.nextRunAt)}`
                : 'Automatic collection paused'}
          </p>
        </form>
        <div className="space-y-2 text-xs text-muted-foreground">
          <h3 className="text-sm font-medium text-foreground">F5 ARP mappings</h3>
          {status?.arp ? (
            <p>
              {status.arp.entries} mappings from {status.arp.files} files · Updated{' '}
              {formatDate(status.arp.updatedAt)}
            </p>
          ) : (
            <p>Upload F5 ARP files to enable endpoint collection.</p>
          )}
          <h3 className="text-sm font-medium text-foreground">Last run</h3>
          {!last && <p>No runs yet</p>}
          {last?.interrupted && <p>Interrupted · {formatDate(last.finishedAt)}</p>}
          {last && !last.interrupted && (
            <p>
              {formatDate(last.finishedAt)} · {last.devices} devices · {last.published} results
              saved · {last.failureCount} failures
            </p>
          )}
          {Boolean(last?.failures.length) && (
            <details>
              <summary className="cursor-pointer font-medium text-foreground">
                View device failures
              </summary>
              <ul className="mt-2 max-h-52 space-y-1 overflow-auto">
                {last?.failures.map((failure, index) => (
                  <li key={index}>
                    {failure.site} / {failure.hostname} · {failure.feature} ·{' '}
                    {failureLabel[failure.reason]}
                  </li>
                ))}
              </ul>
              {last && last.failureCount > last.failures.length && (
                <p>Showing the first {last.failures.length} failures.</p>
              )}
            </details>
          )}
        </div>
      </div>
      {(error || readError) && (
        <p role="alert" className="text-xs text-destructive">
          {error || 'Unable to load collection status. Retrying…'}
        </p>
      )}
    </section>
  )
}
