'use client'

import { useEffect, useState } from 'react'
import { RunHistory } from './run-history'
import Image from 'next/image'
import {
  IconArrowLeft,
  IconCamera,
  IconChevronRight,
  IconDownload,
  IconFileDescription,
  IconFolder,
  IconPlayerPlay,
  IconPlus,
  IconTrash,
  IconUpload,
} from '@tabler/icons-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, LABEL_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { panel, request, warning } from './model'

type Project = { id: string; name: string; count: number }
const evidenceSlots = {
  show_version: 'Version and uptime',
  show_version_gui: 'GUI version',
  ping_gw: 'Gateway ping',
  ip_int_br: 'IP interfaces',
  proc_cpu: 'CPU usage',
  disk_usage: 'Disk usage',
  environment_power: 'Power and environment',
  show_logg: 'Logs',
}
type Slot = keyof typeof evidenceSlots
type Device = {
  manual: Record<Slot, string>
  id: string
  no: string
  hostname: string
  ip: string
  pn: string
  sn: string
  location: string
  rack: string
  ru: string
  ready: boolean
  ambiguous: boolean
  front: string
  back: string
  stats?: { state: string; cpu?: string; mem?: string; storage?: string; missing?: string[] }
}
type Job = {
  month: string
  week: number
  id: string
  action?: string
  status: string
  created: number
  files?: string[]
  error?: string
}
type Detail = {
  zone: string
  name: string
  devices: Device[]
  workers: number
  jobs: Job[]
  template: string
}

const api = '/api/automation?feature=pm'
const deviceHeader = 'No,Hostname,PN,SN,IP,Rack,RU,Location,CPU,RAM,Storage'
const loginHeader =
  'Location,Hostname,login_method,device_type,ip_address,username,password,ping_gw,leaf_id,apic_ip'
const uploadStyle =
  'w-full min-w-0 truncate rounded-lg border border-dashed px-3 py-2 text-xs file:mr-2 file:cursor-pointer file:rounded file:bg-muted file:px-2 file:py-1.5'
async function post(url: string, body: object) {
  const binary = body instanceof File
  const response = await request(url, {
    method: 'POST',
    headers: {
      'X-Netroku-Action': 'automation',
      'Content-Type': binary ? 'application/octet-stream' : 'application/json',
    },
    body: binary ? body : JSON.stringify(body),
  })
  return response.json()
}

function CsvField({ credentials = false }: { credentials?: boolean }) {
  const name = credentials ? 'Credentials' : 'Devices'
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={name} className="text-sm font-medium">
          {name} CSV
        </label>
        <a
          className="text-xs text-primary underline underline-offset-4"
          download={`pm-${name.toLowerCase()}.csv`}
          href={
            'data:text/csv;charset=utf-8,' +
            encodeURIComponent((credentials ? loginHeader : deviceHeader) + '\r\n')
          }
        >
          Download template
        </a>
      </div>
      <input id={name} type="file" name="csv" accept=".csv" required className={uploadStyle} />
    </div>
  )
}

async function readCsv(form: HTMLFormElement) {
  const file = new FormData(form).get('csv')
  if (
    !(file instanceof File) ||
    !file.size ||
    file.size > 8 * 1024 * 1024 ||
    !file.name.toLowerCase().endsWith('.csv')
  )
    throw new Error('Choose a nonempty CSV up to 8 MiB.')
  return file.text()
}

export function PMProjects() {
  const [list, setList] = useState<Project[]>()
  const [project, select] = useState('')
  const [create, showCreate] = useState(false)
  const [error, fail] = useState('')
  const [pending, wait] = useState(false)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let valid = true
    request(api)
      .then((r) => r.json())
      .then((data) => {
        if (valid) {
          setList(data.projects)
          fail('')
        }
      })
      .catch((e) => {
        if (valid) fail(e.message)
      })
    return () => {
      valid = false
    }
  }, [revision])
  if (project)
    return (
      <ProjectView
        key={project}
        id={project}
        back={() => {
          select('')
          refresh((n) => n + 1)
        }}
      />
    )
  const creating = create || list?.length === 0
  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:p-9">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className={LABEL_CLS}>Netroku Automation</p>
          <h1 className="font-serif text-2xl font-semibold">Preventive Maintenance</h1>
        </div>
        {!creating && list && (
          <Button onClick={() => showCreate(true)}>
            <IconPlus />
            New project
          </Button>
        )}
      </header>
      {creating && (
        <form
          className={panel + ' max-w-2xl space-y-5 p-5'}
          onSubmit={async (e) => {
            e.preventDefault()
            const form = e.currentTarget
            wait(true)
            fail('')
            try {
              const result = await post(api, {
                action: 'create',
                name: new FormData(form).get('name'),
                inventory: await readCsv(form),
              })
              showCreate(false)
              select(result.id)
            } catch (e) {
              fail((e as Error).message)
            } finally {
              wait(false)
            }
          }}
        >
          <div className="space-y-1">
            <h2 className="font-semibold">Create a PM project</h2>
            <p className="text-sm text-muted-foreground">
              Upload the device list to create a folder and two photo slots for each device. You can
              add collection credentials later.
            </p>
          </div>
          <label className="block">
            <span className={LABEL_CLS}>Project name</span>
            <input
              className={INPUT_CLS}
              required
              maxLength={100}
              name="name"
              placeholder="Site and maintenance period"
            />
          </label>
          <CsvField />
          <p className="text-xs text-muted-foreground">
            Use the make_pm devices CSV. Hostname is required. Include IP for credential matching.
          </p>
          <div className="flex justify-end gap-2">
            {!!list?.length && (
              <Button
                variant="outline"
                type="button"
                onClick={() => {
                  showCreate(false)
                  fail('')
                }}
              >
                Cancel
              </Button>
            )}
            <Button disabled={pending}>{pending ? 'Creating…' : 'Create project'}</Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className={warning}>
          {error}{' '}
          {!list && (
            <Button variant="link" onClick={() => refresh((n) => n + 1)}>
              Retry
            </Button>
          )}
        </p>
      )}
      {!list && !error && <p role="status">Loading projects…</p>}
      {!!list?.length && (
        <div className={panel + ' divide-y'}>
          {list.map((p) => (
            <button
              className="flex w-full items-center gap-3 p-4 text-left hover:bg-muted/50"
              key={p.id}
              onClick={() => {
                fail('')
                select(p.id)
              }}
            >
              <IconFolder className="shrink-0 text-primary" size={20} />
              <span className="mr-auto truncate text-sm font-medium">{p.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{p.count} devices</span>
              <IconChevronRight size={16} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Photo({
  side,
  device,
  url,
  disabled,
  refresh,
}: {
  side: 'front' | 'back' | Slot
  device: Device
  url: string
  disabled: boolean
  refresh: () => void
}) {
  const [hover, setHover] = useState(false)
  const [uploading, wait] = useState(false)
  const [error, fail] = useState('')
  const photoUrl = `${url}&device=${device.id}&photo=${side}`
  const physical = side === 'front' || side === 'back'
  const version = physical ? device[side] : device.manual[side]
  const filename = (physical ? 'physical-' : '') + side + '.png'
  const src = photoUrl + '&v=' + version
  async function clear() {
    if (!window.confirm('Remove ' + filename + ' from ' + device.hostname + '?')) return
    wait(true)
    fail('')
    try {
      await post(url + '&device=' + device.id, { action: 'clear-evidence', slot: side })
      refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  async function upload(file?: File) {
    if (!file || uploading || disabled) return
    fail('')
    wait(true)
    try {
      const ext = file.name.split('.').pop()?.toLowerCase()
      if (!ext || !['png', 'jpg', 'jpeg', '3gp'].includes(ext) || file.size > 32 * 1024 * 1024)
        throw new Error('Choose a PNG, JPG or 3GP up to 32 MiB.')
      await post(photoUrl + '&ext=' + ext, file)
      refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <div
      className="min-w-0 space-y-2"
      onPaste={(e) => {
        const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'))
        if (file) {
          e.preventDefault()
          void upload(file)
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-1 text-sm font-medium capitalize">
        {physical ? side : evidenceSlots[side]}
        {version && (
          <a
            href={src}
            download={filename}
            className="text-xs font-normal text-primary normal-case underline"
          >
            Download
          </a>
        )}
        {version && !physical && (
          <button
            disabled={disabled || uploading}
            className="text-xs text-destructive"
            onClick={clear}
          >
            Remove
          </button>
        )}
      </div>
      <button
        type="button"
        disabled={disabled || uploading}
        className="w-full rounded-md border px-2 py-1.5 text-xs focus:ring-2 focus:ring-primary"
        onClick={async () => {
          try {
            for (const item of await navigator.clipboard.read()) {
              const type = item.types.find((t) => t === 'image/png' || t === 'image/jpeg')
              if (type) {
                const blob = await item.getType(type)
                await upload(
                  new File([blob], type === 'image/png' ? 'paste.png' : 'paste.jpg', { type }),
                )
                return
              }
            }
            fail('Copy an image first, then press Ctrl+V here.')
          } catch {
            fail('Press Ctrl+V while this button is focused.')
          }
        }}
      >
        Paste image · Ctrl+V
      </button>
      <label
        className={`flex min-h-44 flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-3 text-center text-xs focus-within:ring-2 ${hover ? 'border-primary bg-primary/10' : 'bg-muted/30'} ${disabled || uploading ? 'opacity-60' : 'cursor-pointer hover:border-primary'}`}
        onDragOver={(e) => {
          e.preventDefault()
          setHover(true)
        }}
        onDragLeave={() => setHover(false)}
        onDrop={(e) => {
          e.preventDefault()
          setHover(false)
          void upload(e.dataTransfer.files[0])
        }}
      >
        <input
          type="file"
          className="sr-only"
          disabled={disabled || uploading}
          accept=".jpg,.jpeg,.png,.3gp"
          aria-label={'Upload ' + side + ' photo'}
          onChange={(e) => {
            void upload(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        {version ? (
          <Image
            unoptimized
            width={320}
            height={160}
            alt={device.hostname + ' ' + side}
            src={src}
            className="h-40 w-full rounded-lg object-contain"
          />
        ) : (
          <IconCamera className="text-muted-foreground" size={26} />
        )}
        <span>
          {uploading
            ? 'Saving…'
            : version
              ? 'Drop or choose a replacement'
              : 'Drop a file or click to browse'}
        </span>
        <span className="text-muted-foreground">{filename}</span>
      </label>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function ProjectView({ id, back }: { id: string; back: () => void }) {
  const url = api + '&project=' + id
  const [data, setData] = useState<Detail>()
  const [error, fail] = useState('')
  const [pending, wait] = useState(false)
  const [revision, update] = useState(0)
  const refresh = () => update((n) => n + 1)
  const [query, search] = useState('')
  const [selected, choose] = useState('')
  const [filter, show] = useState('all')
  const [workers, changeWorkers] = useState<number>()
  const [credentials, configure] = useState(false)
  const [slot, setSlot] = useState<Slot>('show_version')
  const [historyMonth, setHistoryMonth] = useState('')
  const [jobId, selectJob] = useState('')
  async function uploadTemplate(file?: File) {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.docx') || file.size > 32 * 1024 * 1024)
      return fail('Choose a DOCX up to 32 MiB.')
    wait(true)
    fail('')
    try {
      await post(url + '&template=1', file)
      toast.success('Template validated and saved for this project.')
      refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    let valid = true
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const result: Detail = await (await request(url)).json()
        if (!valid) return
        setData(result)
        if (['running', 'queued'].includes(result.jobs[0]?.status)) timer = setTimeout(load, 2500)
      } catch (e) {
        if (valid) fail((e as Error).message)
      }
    }
    void load()
    return () => {
      valid = false
      clearTimeout(timer)
    }
  }, [url, revision])
  async function submit(action: string, form?: HTMLFormElement) {
    wait(true)
    fail('')
    try {
      const result = await post(url, {
        action,
        workers: workers ?? data?.workers,
        credentials: form ? await readCsv(form) : undefined,
      })
      if (action === 'delete') {
        if (result.cleanupWarning) toast.warning(result.cleanupWarning)
        else toast.success('PM project deleted.')
        back()
        return
      }
      if (action === 'report' || action === 'collect') {
        setHistoryMonth('')
        selectJob('')
      }
      configure(false)
      refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const devices = data?.devices ?? []
  const ready = devices.filter((d) => d.ready).length
  const complete = devices.filter((d) => d.front && d.back).length
  const visible = devices.filter(
    (d) =>
      (filter === 'all' || (filter === 'missing' ? !(d.front && d.back) : !d.ready)) &&
      [d.hostname, d.ip, d.location, d.sn].join(' ').toLowerCase().includes(query.toLowerCase()),
  )
  const device = visible.find((d) => d.id === selected) ?? visible[0]
  const months = Array.from(new Set(data?.jobs.map((job) => job.month)))
  const month = months.includes(historyMonth) ? historyMonth : months[0]
  const jobs = data?.jobs.filter((job) => job.month === month) ?? []
  const job = jobs.find((item) => item.id === jobId) ?? jobs[0]
  const latest = data?.jobs[0]
  const busy = pending || ['running', 'queued'].includes(latest?.status ?? '')
  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-4 sm:p-7 lg:p-9">
      <button
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-primary"
        onClick={back}
      >
        <IconArrowLeft size={16} />
        Preventive Maintenance
      </button>
      {error && (
        <div role="alert" className={warning}>
          {error}
          <Button
            variant="link"
            onClick={() => {
              fail('')
              refresh()
            }}
          >
            Refresh
          </Button>
        </div>
      )}
      {!data && !error && <p>Loading project…</p>}
      {data && (
        <>
          <header className="flex flex-wrap items-center gap-3">
            <div className="mr-auto space-y-1">
              <h1 className="font-serif text-2xl font-semibold break-all">{data.name}</h1>
              <p className="text-sm text-muted-foreground">
                {devices.length} devices · {complete} with both photos · {ready} ready to collect
              </p>
            </div>
            <Button variant="outline" disabled={busy} onClick={() => configure(!credentials)}>
              <IconUpload />
              {ready ? 'Update credentials' : 'Add credentials'}
            </Button>
            <Button disabled={busy} onClick={() => submit('report')}>
              <IconFileDescription />
              Generate Word report
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" className="text-destructive" disabled={busy}>
                  <IconTrash />
                  Delete project
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete {data.name}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This permanently deletes the project, its device list, saved credentials,
                    photos, evidence, and reports stored in Netroku.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" onClick={() => void submit('delete')}>
                    Delete project
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </header>
          <details className={panel + ' p-4 text-sm'}>
            <summary className="cursor-pointer font-medium">
              Word template · {data.template}
            </summary>
            <div className="mt-3 space-y-3">
              <p className="text-xs text-muted-foreground">
                Check the cover, dates, static tables and health statements before generating. Use
                the device loop and placeholders from the current template. Uploading a DOCX
                replaces the template for this project.
              </p>
              <div className="flex flex-wrap items-center gap-4">
                <a className="text-primary underline" href={url + '&template=1'} download>
                  Download current template
                </a>
                {data.template === 'project-template.docx' && (
                  <Button
                    size="sm"
                    disabled={busy}
                    variant="outline"
                    onClick={() => {
                      if (window.confirm('Restore the default template for this project?'))
                        void submit('reset-template')
                    }}
                  >
                    Restore default
                  </Button>
                )}
              </div>
              <label className="block space-y-2">
                <span>Replace template (.docx)</span>
                <input
                  disabled={busy}
                  className={uploadStyle}
                  type="file"
                  accept=".docx"
                  onChange={(e) => {
                    void uploadTemplate(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </label>
            </div>
          </details>
          {credentials && (
            <form
              className={panel + ' max-w-xl space-y-3 p-5'}
              onSubmit={(e) => {
                e.preventDefault()
                void submit('credentials', e.currentTarget)
              }}
            >
              <CsvField credentials />
              <p className="text-xs text-muted-foreground">
                Use a make_pm credentials CSV. Saving replaces the encrypted logins for this
                project. Check the matched devices before collection.
              </p>
              <Button size="sm" disabled={busy}>
                Save and match
              </Button>
            </form>
          )}
          {ready > 0 && (
            <div className={panel + ' flex flex-wrap items-center gap-3 p-4 text-sm'}>
              <div className="mr-auto">
                <p>
                  {ready} of {devices.length} devices matched
                </p>
                {ready < devices.length && (
                  <button
                    className="text-xs text-primary underline"
                    onClick={() => {
                      show('unmatched')
                      search('')
                    }}
                  >
                    Review unmatched devices
                  </button>
                )}
              </div>
              <label className="flex items-center gap-2 text-xs">
                Workers
                <select
                  className={SELECT_CLS}
                  value={workers ?? data.workers}
                  onChange={(e) => changeWorkers(Number(e.target.value))}
                >
                  {Array.from({ length: 15 }, (_, i) => (
                    <option key={i}>{i + 1}</option>
                  ))}
                </select>
              </label>
              <Button disabled={busy} onClick={() => submit('collect')}>
                <IconPlayerPlay />
                Collect evidence
              </Button>
            </div>
          )}
          {busy && (
            <p role="status" className="text-sm text-muted-foreground">
              {pending
                ? 'Saving…'
                : `${latest?.action === 'collect' ? 'Evidence collection' : 'Word report'} · ${latest?.status}`}
            </p>
          )}
          {latest?.error && <p className={warning}>{latest.error}</p>}
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(275px,1fr)_2.3fr]">
            <section className={panel + ' min-w-0'}>
              <div className="space-y-2 p-4">
                <input
                  className={INPUT_CLS}
                  placeholder="Find device, IP or serial"
                  aria-label="Find device"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <select
                  className={SELECT_CLS}
                  aria-label="Filter devices"
                  value={filter}
                  onChange={(e) => show(e.target.value)}
                >
                  <option value="all">All devices ({devices.length})</option>
                  <option value="missing">Missing photos ({devices.length - complete})</option>
                  <option value="unmatched">Unmatched ({devices.length - ready})</option>
                </select>
              </div>
              <div className="max-h-60 divide-y overflow-y-auto border-t lg:max-h-[55vh]">
                {visible.map((d) => (
                  <button
                    key={d.id}
                    aria-pressed={d.id === device.id}
                    className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-primary"
                    onClick={() => choose(d.id)}
                  >
                    <span className="mr-auto min-w-0">
                      <span className="block truncate font-medium">{d.hostname}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        #{d.no} · {d.ip || d.location || d.sn || 'No IP'}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-xs">
                      <IconCamera size={14} />
                      {Number(!!d.front) + Number(!!d.back)}/2
                    </span>
                  </button>
                ))}
                {!visible.length && <p className="p-4 text-sm">No matches</p>}
              </div>
            </section>
            {device && (
              <section className={panel + ' min-w-0 space-y-5 p-5'}>
                <div className="space-y-1">
                  <h2 className="font-semibold break-all">{device.hostname}</h2>
                  <p className="text-sm break-all text-muted-foreground">
                    {[device.ip, device.pn, device.sn, device.location, device.rack, device.ru]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {device.ambiguous
                      ? 'Multiple matches. Check duplicate hostnames and IPs.'
                      : device.ready
                        ? 'Credentials matched'
                        : 'No matching credentials'}
                  </p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  {(['front', 'back'] as const).map((side) => (
                    <Photo
                      key={device.id + side}
                      side={side}
                      url={url}
                      device={device}
                      disabled={busy}
                      refresh={refresh}
                    />
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  PNG, JPG or 3GP · Up to 32 MiB. Videos use the first frame. Replacing a photo
                  updates future reports.
                </p>
                <details className="border-t pt-4 text-sm">
                  <summary className="cursor-pointer font-medium">
                    Manual evidence (optional) ·{' '}
                    {Object.values(device.manual).filter(Boolean).length}/8
                  </summary>
                  <p className="my-3 text-xs text-muted-foreground">
                    Choose a slot for this device, then paste or upload a screenshot. Manual images
                    override the corresponding collected image in future reports until removed.
                  </p>
                  <select
                    className={SELECT_CLS + ' mb-3'}
                    aria-label="Evidence slot"
                    value={slot}
                    onChange={(e) => setSlot(e.target.value as Slot)}
                  >
                    {Object.entries(evidenceSlots).map(([key, label]) => (
                      <option key={key} value={key}>
                        {device.manual[key as Slot] ? '✓ ' : ''}
                        {label} · {key}.png
                      </option>
                    ))}
                  </select>
                  <Photo
                    key={device.id + slot}
                    side={slot}
                    url={url}
                    device={device}
                    disabled={busy}
                    refresh={refresh}
                  />
                </details>
                {device.stats && (
                  <div className="space-y-1 border-t pt-4 text-sm">
                    <strong>Latest collection · {device.stats.state}</strong>
                    {device.stats.cpu && (
                      <p>
                        CPU {device.stats.cpu} · Memory {device.stats.mem} · Storage{' '}
                        {device.stats.storage}
                      </p>
                    )}
                    {!!device.stats.missing?.length && (
                      <p className="text-xs text-muted-foreground">
                        Missing evidence · {device.stats.missing.join(', ')}
                      </p>
                    )}
                  </div>
                )}
              </section>
            )}
          </div>
          <RunHistory
            history={jobs}
            months={months}
            month={month}
            zone={data.zone}
            selected={job?.id}
            choose={selectJob}
            setMonth={(m) => {
              setHistoryMonth(m)
              selectJob('')
            }}
            refresh={refresh}
          />
          <section className={panel + ' divide-y text-sm'}>
            <h2 className="p-4 font-semibold">Evidence and reports</h2>
            {!data.jobs.length && (
              <p className="p-4 text-muted-foreground">
                Reports use the latest collection and current photos. Missing evidence is marked in
                the document.
              </p>
            )}
            {job && (
              <div key={job.id} className="flex flex-wrap items-center gap-3 p-4">
                <span>
                  {job.action === 'report'
                    ? 'Word report'
                    : job.action === 'collect'
                      ? 'Evidence collection'
                      : 'PM job'}
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(job.created * 1000).toLocaleString('en-GB', { timeZone: data.zone })}
                </span>
                <span className="mr-auto capitalize">{job.status}</span>
                {job.error && <p className={warning}>{job.error}</p>}
                {job.files?.map((f, i) => (
                  <Button variant="outline" size="sm" asChild key={f}>
                    <a href={`${url}&id=${job.id}&file=${i}`} download>
                      <IconDownload />
                      {f}
                    </a>
                  </Button>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
