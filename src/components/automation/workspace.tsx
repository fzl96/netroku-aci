'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  IconPlayerPlay,
  IconPlayerStop,
  IconSettings,
  IconClock,
  IconKey,
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { RunHistory } from './run-history'
import { request, panel, timestamp, warning, type State, type Detail } from './model'
import { Cutover, CutoverResult } from './cutover'
import { Setup } from './setup'
import { Accounts } from './access'
import { Targets } from './targets'
import { Viewer } from './viewer'

function Summary({ run }: { run: Detail }) {
  const groups = Object.entries(run.groups || {})
  const success = groups.reduce((n, [, c]) => n + c.success, 0)
  const failed = groups.reduce((n, [, c]) => n + c.failed, 0)
  const total = success + failed
  if (!total)
    return (
      <div role="status" className={run.error ? warning : panel + ' space-y-3 p-6 text-sm'}>
        <p>{run.error || 'Waiting for the worker to finish. You can leave this page.'}</p>
        {!run.error && !!run.progress?.total && (
          <>
            <progress
              className="h-1.5 w-full accent-primary"
              value={run.progress.done}
              max={run.progress.total}
            />
            <p className="text-xs text-muted-foreground tabular-nums">
              {run.progress.done} of {run.progress.total} finished
            </p>
          </>
        )}
      </div>
    )
  return (
    <section className={panel + ' divide-y'}>
      <div className="flex flex-wrap gap-x-10 gap-y-4 p-5">
        {Object.entries({
          Targets: total,
          Successful: success,
          Failed: failed,
          ...run.metrics,
        }).map(([k, v]) => (
          <div key={k}>
            <p className="text-xs text-muted-foreground capitalize">{k}</p>
            <p
              className={
                'text-2xl font-semibold tabular-nums ' +
                (k === 'Successful'
                  ? 'text-[var(--success-text)]'
                  : k === 'Failed' && v
                    ? 'text-destructive'
                    : '')
              }
            >
              {v}
            </p>
          </div>
        ))}
      </div>
      {!!run.snapshotWarnings?.length && (
        <div className={warning}>
          <strong>Incomplete comparison snapshot</strong>
          <p>
            Health results are shown separately. This run cannot be used as a comparison baseline.
          </p>
          {run.snapshotWarnings.map((message, i) => (
            <p key={i}>{message}</p>
          ))}
        </div>
      )}
      {run.warnings?.map((message) => (
        <p key={message} className={warning}>
          {message}
        </p>
      ))}
      <div className="grid gap-4 p-5 sm:grid-cols-2">
        {groups.map(([name, c]) => (
          <div key={name} className="space-y-2">
            <div className="flex justify-between gap-2 text-xs">
              <strong>{name}</strong>
              <span>
                {c.success} successful · {c.failed} failed
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-destructive/70">
              <div
                className="h-full bg-success"
                style={{ width: (100 * c.success) / (c.success + c.failed) + '%' }}
              />
            </div>
          </div>
        ))}
      </div>
      <div className="space-y-1 px-5 py-3 text-xs break-all text-muted-foreground">
        {run.webex && (
          <p className={run.webex === 'Delivery failed' ? 'text-destructive' : ''}>
            Webex · {run.webex}
          </p>
        )}
        {run.baseline && <p>Baseline · {run.baseline}</p>}
        <p>{run.folder}</p>
      </div>
    </section>
  )
}

function Stop({ send, cutover }: { send: (body: unknown) => Promise<void>; cutover: boolean }) {
  const [asked, ask] = useState(false)
  const [error, fail] = useState('')
  const force = cutover && asked
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      {error || (force && 'Finishing the current device. Force stop can leave it half changed.')}
      <Button
        size="sm"
        variant={force ? 'destructive' : 'outline'}
        disabled={asked && !cutover}
        onClick={() => {
          ask(true)
          fail('')
          send({ action: 'stop', force }).catch((e) => fail(e.message))
        }}
      >
        <IconPlayerStop />
        {force ? 'Force stop' : asked ? 'Stopping…' : 'Stop'}
      </Button>
    </span>
  )
}

const platforms = { 'health-aci': 'ACI', 'health-legacy': 'Legacy' }

export function HealthCheck() {
  const platform = useSearchParams().get('platform')
  const feature = platform === 'legacy' ? 'health-legacy' : 'health-aci'
  return <Workspace key={feature} feature={feature} title="Health Check" autoSelect={!platform} />
}

export function Workspace({
  feature,
  title,
  autoSelect = false,
}: {
  feature: string
  title: string
  autoSelect?: boolean
}) {
  const router = useRouter()
  const base = '/api/automation?feature=' + feature
  const [data, set] = useState<State>()
  const [error, fail] = useState('')
  const [pending, wait] = useState(false)
  const [editing, edit] = useState(false)
  const [signing, sign] = useState(false)
  const [id, choose] = useState('')
  const [month, setMonth] = useState('latest')
  const [revision, reload] = useState(0)
  const refresh = () => reload((n) => n + 1)
  useEffect(() => {
    let valid = true
    let timer: ReturnType<typeof setTimeout>
    async function update() {
      try {
        const res = await request(base + '&id=' + id + '&month=' + month)
        const state: State = await res.json()
        if (valid) {
          if (autoSelect && !state.configured && state.healthCounts?.['health-legacy']) {
            router.replace('/automation/health?platform=legacy')
            return
          }
          set(state)
          fail('')
          if (state.busy || state.otherBusy || state.due)
            timer = setTimeout(update, state.busy || state.otherBusy ? 3000 : 30000)
        }
      } catch (e) {
        if (valid) fail((e as Error).message)
      }
    }
    void update()
    return () => {
      valid = false
      clearTimeout(timer)
    }
  }, [base, id, revision, month, autoSelect, router])
  const typed = !!data?.settings.targets
  const setup = editing || (!data?.configured && !typed)
  async function submit(body: unknown) {
    wait(true)
    try {
      const res = await request(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Netroku-Action': 'automation' },
        body: JSON.stringify(body),
      })
      const result = await res.json()
      if (result.platform && feature !== 'health-' + result.platform) {
        router.replace('/automation/health?platform=' + result.platform)
        return
      }
      if (result.id) {
        setMonth('latest')
        choose('')
      }
      edit(false)
      refresh()
    } finally {
      wait(false)
    }
  }
  const run = data?.selected
  const changing = !!run?.request && run.request.mode !== 'check'
  const other = feature === 'health-aci' ? 'health-legacy' : 'health-aci'
  const hasHealthDevices = Object.values(data?.healthCounts ?? {}).some(Boolean)
  return (
    <div className="mx-auto max-w-[1500px] space-y-5 p-4 sm:p-7 lg:p-9">
      <header className="flex flex-wrap items-center gap-3">
        <div className="mr-auto space-y-1">
          <p className="text-[11px] font-semibold tracking-widest text-muted-foreground uppercase">
            Netroku Automation
          </p>
          <h1 className="font-serif text-2xl font-semibold tracking-tight">{title}</h1>
        </div>
        {typed && !signing && (
          <Button size="sm" variant="outline" onClick={() => sign(true)}>
            <IconKey />
            Accounts
          </Button>
        )}
        {data?.busy && <Stop key={data.history[0]?.id} send={submit} cutover={changing} />}
        {data && !setup && !signing && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={pending || data.busy}
              onClick={() => edit(true)}
            >
              <IconSettings />
              Settings
            </Button>
            {!!data.healthCounts?.[other] && (
              <Button
                size="sm"
                disabled={pending || data.busy || data.otherBusy}
                onClick={() => submit({ action: 'run-both' }).catch((e) => fail(e.message))}
              >
                <IconPlayerPlay /> Run both
              </Button>
            )}
            {!typed && (
              <Button
                size="sm"
                variant={data.healthCounts?.[other] ? 'outline' : 'default'}
                disabled={pending || data.busy}
                onClick={() => submit({ action: 'run' }).catch((e) => fail(e.message))}
              >
                <IconPlayerPlay />
                {data.busy
                  ? 'Job active'
                  : !feature.startsWith('health-')
                    ? 'Run now'
                    : feature === 'health-aci'
                      ? 'Run ACI'
                      : 'Run Legacy'}
              </Button>
            )}
          </>
        )}
      </header>
      {data?.healthCounts && hasHealthDevices && !editing && (
        <nav aria-label="Health check results" className="flex gap-5 border-b">
          {Object.entries(platforms).map(([key, label]) => (
            <Link
              key={key}
              href={'/automation/health?platform=' + label.toLowerCase()}
              aria-current={feature === key ? 'page' : undefined}
              className="-mb-px flex items-center gap-2 border-b-2 border-transparent px-1 py-3 text-sm font-medium text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-primary"
            >
              {label}
              <span className="rounded-md bg-muted px-1.5 text-xs tabular-nums">
                {data.healthCounts?.[key]}
              </span>
              {(feature === key ? data.busy : data.otherBusy) && (
                <span className="text-xs">Running</span>
              )}
            </Link>
          ))}
        </nav>
      )}
      {error && (
        <div role="alert" className={warning}>
          {error}{' '}
          <Button variant="link" size="sm" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}
      {!data && !error && <p role="status">Loading automation settings…</p>}
      {data &&
        (signing ? (
          <Accounts
            close={() => {
              sign(false)
              refresh()
            }}
          />
        ) : setup ? (
          <>
            <p className="text-sm text-muted-foreground">
              {data.configured
                ? 'Update settings for future runs.'
                : 'Set up your first run. Saving a manual schedule won’t contact any devices.'}
            </p>
            <Setup
              feature={feature}
              data={data}
              pending={pending}
              save={submit}
              cancel={() => edit(false)}
            />
          </>
        ) : (
          <>
            {typed && !data.accounts && (
              <p className={warning}>
                Add a sign-in account before the first run.{' '}
                <Button variant="link" size="sm" onClick={() => sign(true)}>
                  Add accounts
                </Button>
              </p>
            )}
            {typed && (
              <Targets
                feature={feature}
                data={data}
                pending={pending}
                run={submit}
                openAccounts={() => sign(true)}
              />
            )}
            {!!data.saved?.length && (
              <Cutover
                branches={data.saved}
                enabled={!!data.execution}
                busy={pending || data.busy}
                zone={data.zone}
                act={submit}
              />
            )}
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <IconClock size={16} />
              {data.due
                ? `Next run · ${timestamp(data.due, data.zone)} · ${data.zone}`
                : 'Manual only'}
              {!typed && (
                <span className="ml-auto">
                  {Object.values(data.settings.counts).reduce((sum, n) => sum + n, 0)} inventory
                  rows
                </span>
              )}
            </div>
            {!data.settings.ready && (feature === 'backup' || feature.startsWith('health-')) && (
              <p className={warning}>
                Results won’t be forwarded to Webex.{' '}
                {data.settings.webex === 'off'
                  ? 'Notifications are off.'
                  : 'Add a bot token and room ID in Settings.'}
              </p>
            )}
            <RunHistory
              history={data.history}
              months={data.months ?? []}
              month={data.month}
              zone={data.zone}
              selected={run?.id}
              choose={choose}
              setMonth={(m) => {
                setMonth(m)
                choose('')
              }}
              refresh={refresh}
            />
            {run ? (
              <>
                <Summary run={run} />
                {run.mode && run.mode !== 'check' && <CutoverResult run={run} zone={data.zone} />}
                {feature.startsWith('health-') && (
                  <p className="text-xs text-muted-foreground">
                    Successful counts refer to data collection. Review the health metrics and
                    workbook for device issues. Comparisons use the previous fully successful run.
                  </p>
                )}
                {run.files?.length ? <Viewer key={run.id} base={base} run={run} /> : null}
              </>
            ) : (
              <div className={panel + ' p-10 text-center'}>
                <h3 className="font-medium">Ready for the first run</h3>
                <p className="mt-2 text-sm text-muted-foreground">
                  {data.healthCounts
                    ? 'Start a health check to see results for this platform.'
                    : typed
                      ? 'Enter the devices above and start. Results will appear here.'
                      : 'Choose Run now to collect data. Results will appear here.'}
                </p>
              </div>
            )}
          </>
        ))}
    </div>
  )
}
