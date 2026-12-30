'use client'

import { useState, type FormEvent } from 'react'
import { IconAlertTriangle, IconArrowRight, IconCopy } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, LABEL_CLS } from '@/lib/ui-classes'
import { cn } from '@/lib/utils'
import {
  panel,
  timestamp,
  warning,
  type CutoverBranch,
  type CutoverStep,
  type Detail,
} from './model'

type Mode = 'rollback' | 'rollout'
const modes: Record<Mode, { label: string; text: string }> = {
  rollback: {
    label: 'Rollback to router',
    text: 'Turns the user VLANs and other VLANs with clients on at the router, then shuts the SD-WAN trunk. The configuration is not saved, so a reload returns to the previous state.',
  },
  rollout: {
    label: 'Rollout to SD-WAN',
    text: 'Turns the SD-WAN trunk on, waits for its link, then shuts the user VLANs and any VLAN the last rollback turned on. The configuration is saved on each changed device.',
  },
}

function Steps({ steps }: { steps: CutoverStep[] }) {
  return (
    <ol className="space-y-1 text-xs">
      {steps.map((step, index) => (
        <li key={index} className="flex flex-wrap items-center gap-x-2">
          <span className="w-4 text-right text-muted-foreground tabular-nums">{index + 1}</span>
          <span>
            {step.device} <span className="text-muted-foreground">({step.ip})</span>
          </span>
          <IconArrowRight size={12} aria-hidden />
          <code>
            {step.name}: {step.command}
          </code>
          {step.reason && <span className="text-muted-foreground">{step.reason}</span>}
          {step.status && (
            <span
              className={step.status === 'Done' ? 'text-[var(--success-text)]' : 'text-destructive'}
            >
              {step.status}
            </span>
          )}
        </li>
      ))}
    </ol>
  )
}

function Branch({
  branch,
  mode,
  zone,
  checked,
  toggle,
}: {
  branch: CutoverBranch
  mode?: Mode
  zone: string
  checked?: boolean
  toggle?: () => void
}) {
  const steps = branch.steps ?? (mode ? branch.plans[mode] : [])
  const ready = branch.ready && !branch.recheck
  return (
    <li className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <label className="mr-auto flex items-center gap-2 text-sm font-medium">
          {toggle && <input type="checkbox" checked={checked} onChange={toggle} />}
          {branch.name || branch.site}
          {branch.name && branch.name !== branch.site && (
            <span className="font-normal text-muted-foreground">{branch.site}</span>
          )}
        </label>
        <span className="text-xs text-muted-foreground">
          {branch.checked && `Checked ${timestamp(branch.checked, zone)} · `}
          {branch.outcome ? 'Before' : 'On'} · {branch.position}
        </span>
        {!branch.outcome && (
          <span
            className={cn(
              'rounded-md border px-1.5 py-0.5 text-[11px] font-medium',
              ready
                ? 'border-transparent bg-success-bg text-[var(--success-text)]'
                : 'border-warning-border bg-warning-bg text-[var(--warning-text)]',
            )}
          >
            {ready ? 'Ready' : branch.recheck ? 'Check again' : 'Blocked'}
          </span>
        )}
      </div>
      {branch.outcome && <p className="text-sm">{branch.outcome}.</p>}
      {[branch.recheck, ...branch.blocked].filter(Boolean).map((reason) => (
        <p key={reason} className="text-xs text-destructive">
          {reason}
        </p>
      ))}
      {steps.length > 0 ? (
        <Steps steps={steps} />
      ) : (
        ready && mode && <p className="text-xs">Already in this position.</p>
      )}
      {branch.notes.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Notes · {branch.notes.length}</summary>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {branch.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </details>
      )}
    </li>
  )
}

const LIST = 'max-h-[60vh] divide-y overflow-y-auto border-t'

function Copy({ label, text }: { label: string; text: string }) {
  const [state, set] = useState('')
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() =>
        // The clipboard is only available over HTTPS or on localhost.
        (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(
          () => set('Copied'),
          () => set('Copy is blocked by the browser'),
        )
      }
    >
      <IconCopy /> {state || label}
    </Button>
  )
}

/** What one execution did, with the unfinished branches ready to paste in a chat. */
export function CutoverResult({ run, zone }: { run: Detail; zone: string }) {
  const branches = run.branches ?? []
  const failed = branches.filter((b) => !b.outcome?.startsWith('Completed'))
  const title = run.mode === 'rollout' ? 'Rollout' : 'Rollback'
  const report = [
    `*${title}: ${failed.length} of ${branches.length} branches not completed*`,
    ...failed.map((b) => `- ${b.name || b.site} (${b.site}): ${b.outcome}`),
  ].join('\n')
  return (
    <section className={panel}>
      <div className="flex flex-wrap items-center gap-2 p-5">
        <h2 className="mr-auto text-sm font-semibold">
          {title} result
          {run.requestedBy && (
            <span className="font-normal text-muted-foreground"> · by {run.requestedBy}</span>
          )}
        </h2>
        {failed.length > 0 && (
          <>
            <Copy label="Copy report" text={report} />
            <Copy label="Copy addresses" text={failed.map((b) => b.site).join('\n')} />
          </>
        )}
      </div>
      <ul className={LIST}>
        {branches.map((branch) => (
          <Branch key={branch.site} branch={branch} zone={zone} />
        ))}
      </ul>
    </section>
  )
}

/** Every checked branch stays here, so it can be changed or checked again at any time. */
export function Cutover({
  branches,
  enabled,
  busy,
  zone,
  act,
}: {
  branches: CutoverBranch[]
  enabled: boolean
  busy: boolean
  zone: string
  act: (body: unknown) => Promise<void>
}) {
  const [mode, setMode] = useState<Mode>('rollback')
  const [picked, choose] = useState<string[]>([])
  const [reviewed, review] = useState(false)
  const [confirmation, confirm] = useState('')
  const [error, fail] = useState('')
  const [filter, search] = useState('')
  const chosen = branches.filter((b) => picked.includes(b.site))
  const stuck = chosen.filter((b) => !b.ready || b.recheck || !b.plans[mode].length)
  const phrase = `${mode.toUpperCase()} ${chosen.length}`
  // A plan that changed after it was reviewed must be reviewed again.
  const plan = mode + chosen.map((b) => b.digest).join()
  const [seen, see] = useState(plan)
  if (seen !== plan) {
    see(plan)
    review(false)
    confirm('')
  }
  async function send(body: unknown) {
    fail('')
    try {
      await act(body)
      choose([])
    } catch (e) {
      review(false)
      confirm('')
      fail((e as Error).message)
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    const sites = Object.fromEntries(chosen.map((b) => [b.site, b.digest]))
    void send({ action: 'execute', mode, reviewed, confirmation, sites })
  }
  const shown = branches
    .filter((b) =>
      [b.site, b.name, ...b.devices.flatMap((d) => [d.hostname, d.ip])]
        .join('\n')
        .toLowerCase()
        .includes(filter.toLowerCase()),
    )
    .sort((a, b) => (b.checked ?? 0) - (a.checked ?? 0))
  const every = shown.length > 0 && shown.every((b) => picked.includes(b.site))
  return (
    <form onSubmit={submit} className={panel}>
      <div className="space-y-4 p-5">
        <h2 className="text-sm font-semibold">
          Checked branches{' '}
          <span className="font-normal text-muted-foreground">· {branches.length}</span>
        </h2>
        {!enabled && (
          <p className={warning}>
            Checks work, but changes are turned off on this server (AUTOMATION_CUTOVER).
          </p>
        )}
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="sr-only">Direction</legend>
          {(Object.entries(modes) as [Mode, (typeof modes)[Mode]][]).map(([key, item]) => (
            <label
              key={key}
              className={cn(
                'cursor-pointer space-y-1 rounded-lg border p-4 text-sm',
                mode === key && 'border-primary ring-1 ring-primary',
              )}
            >
              <span className="flex items-center gap-2 font-medium">
                <input
                  type="radio"
                  name="mode"
                  checked={mode === key}
                  onChange={() => setMode(key)}
                />
                {item.label}
              </span>
              <span className="block text-xs text-muted-foreground">{item.text}</span>
            </label>
          ))}
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={every}
              onChange={() => choose(every ? [] : shown.map((b) => b.site))}
            />
            Select all
          </label>
          <input
            className={INPUT_CLS + ' sm:max-w-72'}
            aria-label="Search branches"
            placeholder="Search a branch, hostname or IP"
            value={filter}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          />
          {chosen.length > 0 && (
            <div className="ml-auto flex gap-2">
              {[
                { action: 'check-again', label: 'Check again' },
                { action: 'forget', label: 'Remove from list' },
              ].map(({ action, label }) => (
                <Button
                  key={action}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => send({ action, sites: chosen.map((b) => b.site) })}
                >
                  {label} · {chosen.length}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>
      <ul className={LIST}>
        {shown.map((branch) => (
          <Branch
            key={branch.site}
            branch={branch}
            mode={mode}
            zone={zone}
            checked={picked.includes(branch.site)}
            toggle={() =>
              choose((old) =>
                old.includes(branch.site)
                  ? old.filter((site) => site !== branch.site)
                  : [...old, branch.site],
              )
            }
          />
        ))}
      </ul>
      {error && (
        <p role="alert" className="border-t p-5 text-sm text-destructive">
          {error}
        </p>
      )}
      {enabled && chosen.length > 0 && (
        <div className="space-y-4 border-t p-5">
          {stuck.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              A {mode} is not possible for {stuck.map((b) => b.name || b.site).join(', ')}. Unselect{' '}
              {stuck.length > 1 ? 'them' : 'it'} to continue.
            </p>
          ) : (
            <>
              <p className={cn(warning, 'flex gap-2')}>
                <IconAlertTriangle size={18} className="shrink-0" aria-hidden />
                <span>
                  This changes production devices and briefly interrupts users at{' '}
                  {chosen.map((b) => b.name || b.site).join(', ')}. Every device is read again
                  first. A branch that no longer matches its check is left unchanged.
                </span>
              </p>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(e) => review(e.target.checked)}
                />
                I reviewed every step for the selected branches.
              </label>
              <div className="flex flex-wrap items-end gap-3">
                <label className="w-full sm:w-64">
                  <span className={LABEL_CLS}>
                    Type <code>{phrase}</code> to confirm
                  </span>
                  <input
                    className={INPUT_CLS}
                    autoComplete="off"
                    spellCheck={false}
                    value={confirmation}
                    onChange={(e) => confirm(e.target.value)}
                  />
                </label>
                <Button
                  variant="destructive"
                  disabled={busy || !reviewed || confirmation !== phrase}
                >
                  Start {mode} · {chosen.length}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </form>
  )
}
