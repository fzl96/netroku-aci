'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  IconArrowLeft,
  IconDownload,
  IconFileText,
  IconHistory,
  IconPlus,
  IconSettings,
  IconTemplate,
  IconTrash,
  IconUpload,
} from '@tabler/icons-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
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
import {
  INPUT_CLS,
  LABEL_CLS,
  SELECT_CLS,
  TABLE_SCROLL_CLS,
  MUTED_TABLE_HEAD_CLS,
} from '@/lib/ui-classes'
import { panel, request, timestamp, warning } from './model'

type Parameter = { key: string; label: string; source: 'manual' | 'branch' | 'ip' }
type Template = { id: string; name: string; revision: number; text: string; fields: Parameter[] }
type Summary = Pick<Template, 'id' | 'name' | 'revision'> & { count: number; updated: number }
type Entry = {
  id: string
  templateId: string
  template: string
  revision: number
  branch: string
  ip: string
  engineer: string
  requester: string
  account: string
  created: number
  filename: string
}
type Library = { templates: Summary[]; history: Entry[]; zone: string; more: boolean }
type Screen =
  | { mode: 'templates' | 'history' }
  | { mode: 'edit' | 'generate'; item: Template }
  | { mode: 'file'; record: Entry; text: string }

const api = '/api/automation?feature=branch-template'
const empty: Template = { id: '', name: '', text: '', revision: 0, fields: [] }
const tokens = /<<([^<>\r\n]*)>>/g
const prefix = /<<[ \t]*IP-LAN[ \t]*>>\.\d/
const codeStyle =
  'block w-full min-w-0 overflow-auto rounded-lg border bg-muted/50 p-4 font-mono text-xs leading-5 whitespace-pre'
const section = panel + ' space-y-4 p-5'
const heading = 'font-semibold text-sm'
const fileUrl = (id: string) => api + '&file=' + id

async function post<T>(body: unknown): Promise<T> {
  const response = await request(api, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Netroku-Action': 'automation' },
    body: JSON.stringify(body),
  })
  return response.json()
}

function Download({ entry }: { entry: Entry }) {
  return (
    <Button asChild size="sm" variant="outline">
      <a download={entry.filename} href={fileUrl(entry.id) + '&download=1'}>
        <IconDownload />
        Download
      </a>
    </Button>
  )
}

function Editor({ item, saved }: { item: Template; saved: () => void }) {
  const [name, setName] = useState(item.name)
  const [text, setText] = useState(item.text)
  const [options, setOptions] = useState(() => new Map(item.fields.map((f) => [f.key, f])))
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const keys = Array.from(new Set(Array.from(text.matchAll(tokens), (match) => match[1].trim())))
  const invalid =
    keys.includes('') ||
    /<<|>>/.test(text.replace(tokens, '')) ||
    keys.length > 500 ||
    keys.some((k) => k.length > 120)
  const fields: Parameter[] = invalid
    ? []
    : keys.map((key) => options.get(key) ?? { key, label: key, source: 'manual' })
  function change(f: Parameter) {
    setOptions((old) => new Map(old).set(f.key, f))
  }
  async function upload(file?: File) {
    if (!file) return
    setBusy(true)
    fail('')
    try {
      if (!file.size || file.size > 1024 * 1024 || !file.name.toLowerCase().endsWith('.txt'))
        throw new Error('Choose a nonempty .txt file up to 1 MiB.')
      const content = await file.text()
      if (content.includes('\uFFFD') || content.includes('\0'))
        throw new Error('Choose a UTF-8 text file.')
      setText(content)
      if (!name.trim()) setName(file.name.slice(0, -4))
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || invalid) return
    setBusy(true)
    fail('')
    try {
      await post({ action: 'save', id: item.id, revision: item.revision, name, text, fields })
      toast.success('Template saved.')
      saved()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-5">
      <fieldset disabled={busy} className="grid min-w-0 items-start gap-5 lg:grid-cols-[1.2fr_1fr]">
        <div className={section}>
          <label className="block">
            <span className={LABEL_CLS}>Template name</span>
            <input
              required
              maxLength={120}
              className={INPUT_CLS}
              placeholder="C1111 · New policy · MPLS"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className={heading} htmlFor="branch-text">
              Configuration template
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium focus-within:ring-2 hover:bg-muted">
              <IconUpload size={15} />
              Load .txt
              <input
                className="sr-only"
                type="file"
                accept=".txt,text/plain"
                onChange={(e) => {
                  void upload(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </label>
          </div>
          <textarea
            id="branch-text"
            required
            spellCheck={false}
            wrap="off"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={codeStyle + ' min-h-80 resize-y focus:ring-primary'}
            placeholder={'hostname <<HOSTNAME>>\ninterface Vlan10\n description <<BRANCH NAME>>'}
          />
          <p className="text-xs text-muted-foreground">
            Paste text or load a UTF-8 file up to 1 MiB. Use {'<<NAME>>'} for a required value.
            Names are case-sensitive.
          </p>
        </div>
        <section className={section}>
          <h2 className={heading}>Parameters · {fields.length}</h2>
          {invalid ? (
            <p role="alert" className={warning}>
              Check for empty or incomplete markers. Use up to 500 unique names of 1–120 characters.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {fields.length
                ? 'Choose a display label and value source for each placeholder. Repeated names use the same value.'
                : 'Parameters appear here as you add placeholders to the template.'}
            </p>
          )}
          {fields.map((f) => {
            const lan = f.key === 'IP-LAN' && prefix.test(text)
            return (
              <div key={f.key} className="space-y-2 border-t pt-3">
                <code className="block text-xs break-all text-primary">{'<<' + f.key + '>>'}</code>
                <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
                  <label>
                    <span className={LABEL_CLS}>Display label</span>
                    <input
                      className={INPUT_CLS}
                      required
                      maxLength={120}
                      value={f.label}
                      onChange={(e) => change({ ...f, label: e.target.value })}
                    />
                  </label>
                  <label>
                    <span className={LABEL_CLS}>Value source</span>
                    <select
                      className={SELECT_CLS}
                      value={f.source}
                      onChange={(e) =>
                        change({ ...f, source: e.target.value as Parameter['source'] })
                      }
                    >
                      <option value="manual">Manual entry</option>
                      <option disabled={lan} value="branch">
                        Branch name
                      </option>
                      <option disabled={lan} value="ip">
                        Branch IP
                      </option>
                    </select>
                  </label>
                </div>
              </div>
            )
          })}
        </section>
      </fieldset>
      {error && (
        <p role="alert" className={warning}>
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button disabled={busy || invalid}>{busy ? 'Working…' : 'Save template'}</Button>
      </div>
    </form>
  )
}

function Generate({ item, generated }: { item: Template; generated: (record: Entry) => void }) {
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const retry = useRef('')
  const manual = item.fields.filter((f) => f.source === 'manual')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const values = Object.fromEntries(manual.map((f, i) => [f.key, form.get('parameter-' + i)]))
    if (!retry.current)
      retry.current = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('')
    setBusy(true)
    fail('')
    try {
      const record = await post<Entry>({
        action: 'generate',
        id: item.id,
        revision: item.revision,
        requestId: retry.current,
        branch: form.get('branch'),
        ip: form.get('ip'),
        engineer: form.get('engineer'),
        requester: form.get('requester'),
        values,
      })
      generated(record)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="space-y-5"
      onChange={() => {
        retry.current = ''
      }}
      onSubmit={submit}
      autoComplete="off"
    >
      <fieldset disabled={busy} className="grid min-w-0 items-start gap-5 lg:grid-cols-[2fr_3fr]">
        <section className={section}>
          <h2 className={heading}>Branch details</h2>
          {[
            ['branch', 'Branch name', 'Jakarta Central'],
            ['ip', 'Branch IP', '192.0.2.1'],
            ['engineer', 'Staging engineer', 'Optional'],
            ['requester', 'Customer requester', 'Optional'],
          ].map(([name, label, placeholder]) => (
            <label key={name} className="block">
              <span className={LABEL_CLS}>{label}</span>
              <input
                required={placeholder !== 'Optional'}
                name={name}
                className={INPUT_CLS}
                maxLength={120}
                placeholder={placeholder}
              />
              {item.fields
                .filter((f) => f.source === name)
                .map((f) => (
                  <span className="mt-1 block text-xs text-muted-foreground" key={f.key}>
                    Used for {f.label} · {'<<' + f.key + '>>'}
                  </span>
                ))}
            </label>
          ))}
        </section>
        <section className={section}>
          <h2 className={heading}>Template parameters · {manual.length}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {manual.map((f, i) => {
              const lan = f.key === 'IP-LAN' && prefix.test(item.text)
              return (
                <label key={f.key} className="min-w-0">
                  <span className="mb-1 block text-sm font-medium break-words">{f.label}</span>
                  <code className="mb-2 block text-xs break-all text-muted-foreground">
                    {'<<' + f.key + '>>'}
                  </code>
                  <input
                    className={INPUT_CLS}
                    name={'parameter-' + i}
                    required
                    maxLength={4096}
                    placeholder={lan ? '192.0.2' : undefined}
                    spellCheck={false}
                  />
                  {lan && (
                    <span className="text-xs text-muted-foreground">
                      First three octets only. The template adds the last octet.
                    </span>
                  )}
                </label>
              )
            })}
          </div>
          <details className="min-w-0 border-t pt-3">
            <summary className="cursor-pointer text-sm">View template</summary>
            <pre className={codeStyle + ' mt-3 max-h-80'}>{item.text}</pre>
          </details>
        </section>
      </fieldset>
      {error && (
        <p role="alert" className={warning}>
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button disabled={busy}>
          <IconFileText />
          {busy ? 'Saving…' : 'Generate and save .txt'}
        </Button>
      </div>
    </form>
  )
}

type DeleteTarget = Pick<Template, 'id' | 'name' | 'revision'> | Entry

function DeleteButton({
  item,
  busy,
  remove,
}: {
  item: DeleteTarget
  busy: boolean
  remove: (item: DeleteTarget) => Promise<void>
}) {
  const file = 'filename' in item
  const title = file ? 'Delete history entry' : 'Delete template'
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={busy}
          aria-label={title + ' for ' + (file ? item.branch : item.name)}
        >
          <IconTrash /> Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}?</AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {file ? (
              <>
                This permanently removes the history entry for <strong>{item.branch}</strong> (
                {item.ip}) and its saved file <strong>{item.filename}</strong>.
              </>
            ) : (
              <>
                This permanently removes <strong>{item.name}</strong> from Templates. Previously
                generated files stay available in History.
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => void remove(item)}>
            {title}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function BranchTemplates() {
  const [screen, show] = useState<Screen>({ mode: 'templates' })
  const [library, setLibrary] = useState<Library>()
  const [filter, setFilter] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, reload] = useState(0)
  const history = screen.mode === 'history'
  const home = screen.mode === 'templates' || history
  const query = new URLSearchParams({ filter, search, page: String(page) }).toString()
  useEffect(() => {
    if (!home) return
    const controller = new AbortController()
    const timer = setTimeout(
      async () => {
        try {
          const res = await request(api + '&' + query, { signal: controller.signal })
          const data: Library = await res.json()
          if (!controller.signal.aborted) {
            setLibrary(data)
            fail('')
          }
        } catch (e) {
          if (!controller.signal.aborted) fail((e as Error).message)
        }
      },
      search ? 200 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [home, query, refresh, search])
  function visit(next: Screen) {
    show(next)
    fail('')
    window.scrollTo({ top: 0 })
  }
  function goHistory(id = '') {
    setFilter(id)
    setPage(0)
    setSearch('')
    reload((n) => n + 1)
    visit({ mode: 'history' })
  }
  async function open(mode: 'edit' | 'generate' | 'file', id: string) {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      if (mode === 'file') {
        const res = await request(fileUrl(id))
        visit({ mode, ...(await res.json()) })
      } else {
        const res = await request(api + '&template=' + id)
        visit({ mode, item: await res.json() })
      }
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const zone = library?.zone ?? 'Asia/Jakarta'
  const templates = library?.templates ?? []
  const rows = library?.history ?? []
  function back() {
    setSearch('')
    setFilter('')
    setPage(0)
    visit({ mode: 'templates' })
  }
  async function remove(item: DeleteTarget) {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      const file = 'filename' in item
      await post(
        file
          ? { action: 'delete-file', id: item.id, filename: item.filename }
          : { action: 'delete-template', id: item.id, revision: item.revision },
      )
      if (file) {
        if (rows.length === 1 && page > 0) setPage(page - 1)
        visit({ mode: 'history' })
      } else back()
      setLibrary(
        (old) =>
          old && {
            ...old,
            templates: file ? old.templates : old.templates.filter((t) => t.id !== item.id),
            history: file ? old.history.filter((r) => r.id !== item.id) : old.history,
          },
      )
      reload((n) => n + 1)
      toast.success(file ? 'History entry and file deleted.' : 'Template deleted.')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:p-9">
      {!home && (
        <button
          type="button"
          className="flex items-center gap-1 text-sm text-muted-foreground hover:text-primary"
          onClick={screen.mode === 'file' ? () => visit({ mode: 'history' }) : back}
        >
          <IconArrowLeft size={16} />
          {screen.mode === 'file' ? 'History' : 'Templates'}
        </button>
      )}
      <header className="flex flex-wrap items-center gap-3">
        <div className="mr-auto min-w-0">
          <p className={LABEL_CLS}>
            {home ? 'Netroku Automation' : 'Branch Configuration Generator'}
          </p>
          <h1 className="font-serif text-2xl font-semibold break-words">
            {screen.mode === 'edit'
              ? screen.item.id
                ? 'Template settings'
                : 'New template'
              : screen.mode === 'generate'
                ? screen.item.name
                : screen.mode === 'file'
                  ? screen.record.branch
                  : 'Branch Configuration Generator'}
          </h1>
        </div>
        {home && (
          <Button disabled={busy} onClick={() => visit({ mode: 'edit', item: empty })}>
            <IconPlus />
            New template
          </Button>
        )}
        {screen.mode === 'generate' && (
          <Button variant="outline" onClick={() => visit({ mode: 'edit', item: screen.item })}>
            <IconSettings />
            Settings
          </Button>
        )}
        {screen.mode === 'file' && <Download entry={screen.record} />}
        {screen.mode === 'file' && (
          <DeleteButton item={screen.record} busy={busy} remove={remove} />
        )}
        {screen.mode === 'edit' && screen.item.id && (
          <DeleteButton item={screen.item} busy={busy} remove={remove} />
        )}
      </header>
      {home && (
        <nav className="flex gap-6 border-b" aria-label="Branch configurations">
          {(['templates', 'history'] as const).map((mode) => (
            <button
              disabled={busy}
              key={mode}
              aria-pressed={screen.mode === mode}
              onClick={mode === 'history' ? () => goHistory() : back}
              className="-mb-px flex items-center gap-2 border-b-2 border-transparent py-3 text-sm font-medium text-muted-foreground capitalize hover:text-foreground aria-pressed:border-primary aria-pressed:text-primary"
            >
              {mode === 'history' ? <IconHistory size={17} /> : <IconTemplate size={17} />}
              {mode}
            </button>
          ))}
        </nav>
      )}
      {error && (
        <div className={warning} role="alert">
          {error}{' '}
          {home && (
            <Button size="sm" variant="link" onClick={() => reload((n) => n + 1)}>
              Refresh
            </Button>
          )}
        </div>
      )}
      {home && !library && !error && <p role="status">Loading templates…</p>}
      {screen.mode === 'templates' &&
        library &&
        (templates.length ? (
          <div className="grid items-stretch gap-4 md:grid-cols-2">
            {templates.map((t) => (
              <section key={t.id} className={panel + ' flex min-w-0 flex-col gap-4 p-5'}>
                <div className="flex items-start gap-3">
                  <IconTemplate size={22} className="shrink-0 text-primary" />
                  <div className="min-w-0">
                    <h2 className="font-semibold break-words">{t.name}</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t.count} parameters · Updated {timestamp(t.updated, zone)}
                    </p>
                  </div>
                </div>
                <div className="mt-auto flex flex-wrap items-center gap-2 border-t pt-4">
                  <Button size="sm" disabled={busy} onClick={() => open('generate', t.id)}>
                    Generate
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    variant="outline"
                    onClick={() => open('edit', t.id)}
                  >
                    <IconSettings />
                    Settings
                  </Button>
                  <Button
                    size="sm"
                    className="ml-auto"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => goHistory(t.id)}
                  >
                    <IconHistory />
                    History
                  </Button>
                  <DeleteButton item={t} busy={busy} remove={remove} />
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className={panel + ' space-y-2 p-10 text-center'}>
            <h2 className="font-semibold">Create your first template</h2>
            <p className="text-sm text-muted-foreground">
              Choose New template to paste a configuration or load a .txt file.
            </p>
          </div>
        ))}
      {history && library && (
        <section className={panel + ' min-w-0 overflow-hidden'}>
          <div className="grid gap-3 border-b p-4 sm:grid-cols-[1fr_18rem]">
            <input
              type="search"
              aria-label="Search configurations"
              className={INPUT_CLS}
              value={search}
              placeholder="Search branch, IP, template or person"
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(0)
              }}
            />
            <select
              className={SELECT_CLS}
              aria-label="Filter by template"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value)
                setPage(0)
              }}
            >
              <option value="">All templates</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          {rows.length ? (
            <div className={TABLE_SCROLL_CLS}>
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    {[
                      'Branch / IP',
                      'Template',
                      'Generated · ' + zone,
                      'Engineer / Account',
                      'Requested by',
                      'File',
                    ].map((s) => (
                      <th key={s} className={MUTED_TABLE_HEAD_CLS}>
                        {s}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((r) => (
                    <tr key={r.id} className="hover:bg-muted/40 [&>td]:px-4 [&>td]:py-3">
                      <td>
                        <strong className="font-medium">{r.branch}</strong>
                        <span className="block text-xs text-muted-foreground">{r.ip}</span>
                      </td>
                      <td>
                        {r.template}
                        <span className="block text-xs text-muted-foreground">
                          Revision {r.revision}
                        </span>
                      </td>
                      <td className="text-xs whitespace-nowrap">{timestamp(r.created, zone)}</td>
                      <td>
                        {r.engineer || '—'}
                        <span className="block text-xs text-muted-foreground">{r.account}</span>
                      </td>
                      <td>{r.requester || '—'}</td>
                      <td>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="link"
                            size="sm"
                            disabled={busy}
                            onClick={() => open('file', r.id)}
                          >
                            View
                          </Button>
                          <Download entry={r} />
                          <DeleteButton item={r} busy={busy} remove={remove} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="p-8 text-center text-sm text-muted-foreground">
              {filter || search
                ? 'No matching configurations.'
                : 'Generated configurations will appear here.'}
            </p>
          )}
          {(page > 0 || library.more) && (
            <div className="flex items-center justify-end gap-3 border-t p-3 text-sm">
              <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              Page {page + 1}
              <Button variant="outline" disabled={!library.more} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          )}
        </section>
      )}
      {screen.mode === 'edit' && <Editor item={screen.item} saved={back} />}
      {screen.mode === 'generate' && (
        <Generate
          item={screen.item}
          generated={(record) => {
            toast.success('Configuration saved to history.')
            setFilter('')
            setSearch('')
            setPage(0)
            void open('file', record.id)
          }}
        />
      )}
      {screen.mode === 'file' && (
        <section className={section}>
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            {Object.entries({
              'Branch IP': screen.record.ip,
              Template: screen.record.template + ' · Rev ' + screen.record.revision,
              Generated: timestamp(screen.record.created, zone) + ' · ' + zone,
              Engineer: screen.record.engineer,
              Account: screen.record.account,
              'Requested by': screen.record.requester,
            }).map(([k, v]) => (
              <div key={k}>
                <dt className={LABEL_CLS}>{k}</dt>
                <dd className="break-words">{v || '—'}</dd>
              </div>
            ))}
          </dl>
          <h2 className="border-t pt-4 font-mono text-xs break-all">{screen.record.filename}</h2>
          <pre className={codeStyle + ' max-h-[60vh]'}>{screen.text}</pre>
          <Button variant="outline" onClick={back}>
            Back to templates
          </Button>
        </section>
      )}
    </div>
  )
}
