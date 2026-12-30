'use client'

import { useMemo, useState, type FormEvent } from 'react'
import { IconPlayerPlay, IconRefresh } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, LABEL_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { cn } from '@/lib/utils'
import { useAccess } from './access'
import { panel, timestamp, type State } from './model'

const SHOWN = 300
const HELP: Record<string, string> = {
  'branch-audit': 'Only show commands run. Nothing on a device changes.',
  'branch-discovery':
    'Switches are found from each branch router. A name after an address is kept, such as 192.0.2.1 East.',
  cutover:
    'Enter branch routers only. Their switches are found automatically. A check never changes a device.',
  'security-advisories':
    "Only show commands run. Versions are compared with Cisco's public advisory list, and Cisco receives nothing about your devices.",
  'wlc-checklist': 'The list is kept for every run. A name can follow each address.',
}
const ACTION: Record<string, string> = {
  'branch-audit': 'Audit',
  'branch-discovery': 'Read',
  cutover: 'Check',
  'security-advisories': 'Check',
  'wlc-checklist': 'Capture',
}

/** Addresses in pasted text, counted the way the worker reads them. */
export function addresses(text: string) {
  return new Set(text.split(/[\s,;]+/).filter((word) => /^\d{1,3}(\.\d{1,3}){3}$/.test(word)))
}

function Choice({
  name,
  checked,
  choose,
  title,
  text,
}: {
  name: string
  checked: boolean
  choose: () => void
  title: string
  text: string
}) {
  return (
    <label
      className={cn(
        'flex cursor-pointer gap-2 rounded-lg border p-3 text-sm',
        checked && 'border-primary ring-1 ring-primary',
      )}
    >
      <input type="radio" name={name} className="mt-1" checked={checked} onChange={choose} />
      <span>
        <span className="font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{text}</span>
      </span>
    </label>
  )
}

function Picker({
  picked,
  pick,
  zone,
  openAccounts,
}: {
  picked: Set<string>
  pick: (ips: Set<string>) => void
  zone: string
  openAccounts: () => void
}) {
  const { data, error, send } = useAccess(true)
  const [message, say] = useState('')
  const [query, search] = useState('')
  const [kind, setKind] = useState('')
  const [site, setSite] = useState('')
  const [reachable, setReachable] = useState(true)
  const directory = data?.directory
  const devices = useMemo(() => directory?.devices ?? [], [directory])
  const kinds = useMemo(() => [...new Set(devices.map((d) => d.kind))].sort(), [devices])
  const sites = useMemo(() => {
    const found = new Set<string>()
    for (const { site } of devices) {
      const parts = site.split('/').filter(Boolean)
      parts.forEach((_, i) => found.add(parts.slice(0, i + 1).join('/')))
    }
    return [...found].sort()
  }, [devices])
  const list = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return devices.filter(
      (d) =>
        (!kind || d.kind === kind) &&
        (!site || d.site === site || d.site.startsWith(site + '/')) &&
        (!reachable || d.reachable) &&
        words.every((word) =>
          `${d.hostname} ${d.ip} ${d.model} ${d.version} ${d.site}`.toLowerCase().includes(word),
        ),
    )
  }, [devices, query, kind, site, reachable])
  if (!data || !directory)
    return (
      <p role={error ? 'alert' : 'status'} className="text-sm">
        {error || 'Loading Catalyst Center…'}
      </p>
    )
  if (!data.dnac.saved)
    return (
      <p className="text-sm">
        Catalyst Center is not set up yet.{' '}
        <Button type="button" variant="link" size="sm" onClick={openAccounts}>
          Add its address and account
        </Button>
      </p>
    )
  function toggle(ip: string) {
    const next = new Set(picked)
    if (!next.delete(ip)) next.add(ip)
    pick(next)
  }
  const problem = message || directory.error || error
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={directory.busy}
          onClick={() => {
            say('')
            send({ action: 'fetch' }).catch((e) => say(e.message))
          }}
        >
          <IconRefresh />
          {directory.busy
            ? directory.note || 'Reading…'
            : devices.length
              ? 'Read the list again'
              : 'Read device list'}
        </Button>
        {directory.time && (
          <span>
            {devices.length} devices · {timestamp(directory.time, zone)}
          </span>
        )}
        {!directory.busy && directory.note && <span>{directory.note}</span>}
      </div>
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {devices.length > 0 && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              className={INPUT_CLS}
              type="search"
              aria-label="Search devices"
              placeholder="Hostname, IP, model or version"
              value={query}
              onChange={(e) => search(e.target.value)}
              // Enter filters the list. It must not start a run.
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
            />
            <select
              className={SELECT_CLS}
              aria-label="Device type"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              <option value="">All types</option>
              {kinds.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <select
              className={SELECT_CLS}
              aria-label="Location"
              value={site}
              onChange={(e) => setSite(e.target.value)}
            >
              <option value="">All locations</option>
              {sites.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!list.length}
              onClick={() => pick(new Set([...picked, ...list.map((d) => d.ip)]))}
            >
              Select {list.length} shown
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!picked.size}
              onClick={() => pick(new Set())}
            >
              Clear selection
            </Button>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={reachable}
                onChange={(e) => setReachable(e.target.checked)}
              />
              Hide unreachable
            </label>
          </div>
          <div className="max-h-80 overflow-auto rounded-lg border">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">Devices from Catalyst Center</caption>
              <thead className="sticky top-0 bg-muted">
                <tr>
                  {['', 'Device', 'Type', 'Version', 'Location'].map((title) => (
                    <th key={title} className="p-2 font-medium">
                      {title || <span className="sr-only">Select</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {list.slice(0, SHOWN).map((d) => (
                  <tr key={d.ip}>
                    <td className="p-2">
                      <input
                        type="checkbox"
                        aria-label={d.hostname}
                        checked={picked.has(d.ip)}
                        onChange={() => toggle(d.ip)}
                      />
                    </td>
                    <td className="p-2">
                      <span className="font-medium">{d.hostname}</span>
                      <span className="block text-muted-foreground">
                        {d.ip}
                        {!d.reachable && ' · unreachable'}
                      </span>
                    </td>
                    <td className="p-2">
                      {d.kind}
                      <span className="block text-muted-foreground">{d.model}</span>
                    </td>
                    <td className="p-2">{d.version || '–'}</td>
                    <td className="p-2">{d.site || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.length > SHOWN && (
            <p className="text-xs text-muted-foreground">
              Showing {SHOWN} of {list.length}. Selecting all includes the rest.
            </p>
          )}
        </>
      )}
    </div>
  )
}

/** Device list and run button of the features that sign in to typed addresses. */
export function Targets({
  feature,
  data,
  pending,
  run,
  openAccounts,
}: {
  feature: string
  data: State
  pending: boolean
  run: (body: unknown) => Promise<void>
  openAccounts: () => void
}) {
  const groups = data.settings.targets ?? []
  const [texts, setTexts] = useState(() =>
    Object.fromEntries(groups.map(({ key, text }) => [key, text])),
  )
  const [source, setSource] = useState(data.settings.source ?? 'manual')
  const [discover, setDiscover] = useState(!!data.settings.discover)
  const [picked, pick] = useState(
    () => new Set(data.settings.source === 'dnac' ? addresses(groups[0]?.text ?? '') : []),
  )
  const [error, fail] = useState('')
  const fromCenter = !!data.settings.choices && source === 'dnac'
  const count = fromCenter
    ? picked.size
    : groups.reduce((sum, { key }) => sum + addresses(texts[key] ?? '').size, 0)
  async function submit(event: FormEvent) {
    event.preventDefault()
    fail('')
    try {
      await run({
        action: 'run',
        targets: fromCenter ? { [groups[0].key]: [...picked].join('\n') } : texts,
        ...(data.settings.choices ? { source, discover: !fromCenter && discover } : {}),
      })
    } catch (e) {
      fail((e as Error).message)
    }
  }
  return (
    <form onSubmit={submit} className={panel + ' space-y-4 p-5'}>
      {data.settings.choices && (
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className={LABEL_CLS}>Device source</legend>
          <Choice
            name="source"
            checked={!fromCenter}
            choose={() => setSource('manual')}
            title="Enter addresses"
            text="Type or paste your own list."
          />
          <Choice
            name="source"
            checked={fromCenter}
            choose={() => setSource('dnac')}
            title="Pick from Catalyst Center"
            text="Choose switches and routers from its inventory."
          />
        </fieldset>
      )}
      {fromCenter ? (
        <Picker picked={picked} pick={pick} zone={data.zone} openAccounts={openAccounts} />
      ) : (
        <>
          <div className={cn('grid gap-4', groups.length > 1 && 'md:grid-cols-2')}>
            {groups.map(({ key, label }) => (
              <label key={key} className="block">
                <span className={LABEL_CLS}>{label} · one address per line</span>
                <textarea
                  className={cn(INPUT_CLS, 'h-auto min-h-24 resize-y py-2 font-mono')}
                  rows={4}
                  value={texts[key] ?? ''}
                  onChange={(e) => setTexts({ ...texts, [key]: e.target.value })}
                  placeholder={'192.0.2.1\n192.0.2.2'}
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
            ))}
          </div>
          {data.settings.choices && (
            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className={LABEL_CLS}>Devices to include</legend>
              <Choice
                name="discover"
                checked={!discover}
                choose={() => setDiscover(false)}
                title="Exactly this list"
                text="Only the addresses you entered, in the same order."
              />
              <Choice
                name="discover"
                checked={discover}
                choose={() => setDiscover(true)}
                title="Find switches from routers"
                text="Adds the switches each router shows in ARP and CDP."
              />
            </fieldset>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <p className="mr-auto max-w-prose text-xs text-muted-foreground">{HELP[feature]}</p>
        <Button disabled={pending || data.busy || !count || !data.accounts}>
          <IconPlayerPlay />
          {data.busy
            ? 'Running…'
            : `${ACTION[feature] ?? 'Run'} ${count || ''} ${count === 1 ? 'device' : 'devices'}`}
        </Button>
      </div>
    </form>
  )
}
