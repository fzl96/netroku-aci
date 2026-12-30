import { useEffect, useState } from 'react'
import { IconAlertTriangle, IconDownload, IconArrowsDiff } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, SELECT_CLS, LABEL_CLS } from '@/lib/ui-classes'
import { type State, type Detail, type BackupNode, request, timestamp, panel } from './model'

function useResult<T>(
  url: string,
  load: (url: string) => Promise<T>,
): { data?: T; error?: string } {
  const [result, set] = useState<{ url: string; data?: T; error?: string }>()
  useEffect(() => {
    let valid = true
    if (url)
      load(url)
        .then((data) => {
          if (valid) set({ url, data })
        })
        .catch((e) => {
          if (valid) set({ url, error: e.message })
        })
    return () => {
      valid = false
    }
  }, [url, load])
  return result?.url === url ? result : {}
}
async function readJSON(url: string): Promise<State> {
  return (await request(url)).json()
}
async function readText(url: string) {
  const response = await request(url)
  if (url.includes('&against=')) return (await response.json()).diff as string
  return response.text()
}
async function readBook(url: string) {
  const [xlsx, bytes] = await Promise.all([
    import('xlsx'),
    request(url).then((r) => r.arrayBuffer()),
  ])
  const book = xlsx.read(bytes, { type: 'array', cellHTML: false })
  const cache = new Map<string, string[][]>()
  function rows(name: string) {
    const existing = cache.get(name)
    if (existing) return existing
    const sheet = book.Sheets[name]
    const values = xlsx.utils.sheet_to_json<string[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
      blankrows: true,
    })
    // Keep the device and interface visible when filtering merged endpoint rows.
    for (const { s, e } of sheet['!merges'] ?? []) {
      if (s.c !== e.c) continue
      for (let r = s.r + 1; r <= e.r && r < values.length; r++) values[r][s.c] = values[s.r][s.c]
    }
    cache.set(name, values)
    return values
  }
  return { names: book.SheetNames, rows }
}

// Columns that say whether a row is in order, and the values that mean it is.
const JUDGED = ['Status', 'Access', 'Findings', 'Attention', 'Result']
const IN_ORDER = /^(OK(, .*)?|None|Not affected)?$/

function saveCsv(name: string, rows: string[][]) {
  // A leading apostrophe keeps a spreadsheet from running a device's text as a formula.
  const cell = (value: unknown) =>
    '"' +
    String(value ?? '')
      .replace(/^(?=[=+\-@])/, "'")
      .replaceAll('"', '""') +
    '"'
  const text = rows.map((row) => row.map(cell).join(',')).join('\r\n')
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv' }))
  link.download = name.toLowerCase().replaceAll(' ', '-') + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function Workbook({ url }: { url: string }) {
  const { data, error } = useResult(url, readBook)
  const [tab, select] = useState('')
  const [filter, search] = useState('')
  const [urgent, only] = useState(false)
  const [page, go] = useState(0)
  if (!data) return <p role="status">{error || 'Opening workbook…'}</p>
  const name = tab || data.names[0]
  const [header, ...rows] = data.rows(name)
  const judged = JUDGED.map((title) => header?.indexOf(title) ?? -1).filter((i) => i >= 0)
  const attention = rows.filter((r) => judged.some((i) => !IN_ORDER.test(r[i])))
  const found = (urgent && judged.length ? attention : rows).filter((r) =>
    r.join(' ').toLowerCase().includes(filter.toLowerCase()),
  )
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <select
          className={SELECT_CLS}
          aria-label="Worksheet"
          value={name}
          onChange={(e) => {
            select(e.target.value)
            search('')
            only(false)
            go(0)
          }}
        >
          {data.names.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <input
          className={INPUT_CLS}
          aria-label="Search sheet"
          placeholder="Search this sheet"
          value={filter}
          onChange={(e) => {
            search(e.target.value)
            go(0)
          }}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        {judged.length > 0 && (
          <Button
            variant={urgent ? 'secondary' : 'outline'}
            size="sm"
            aria-pressed={urgent}
            onClick={() => {
              only(!urgent)
              go(0)
            }}
          >
            <IconAlertTriangle />
            Needs attention · {attention.length}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!found.length}
          onClick={() => saveCsv(name, [header, ...found])}
        >
          <IconDownload />
          CSV of these rows
        </Button>
      </div>
      <div className="max-h-[55vh] overflow-auto rounded-lg border">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-muted">
            <tr>
              {header?.map((value, i) => (
                <th key={i} className="px-3 py-2.5 whitespace-nowrap">
                  {value}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {found.slice(page * 100, page * 100 + 100).map((row, i) => (
              <tr key={i} className="border-t even:bg-muted/30 hover:bg-muted">
                {row.map((value, j) => (
                  <td
                    className="max-w-md min-w-24 px-3 py-2 break-words whitespace-pre-wrap"
                    key={j}
                  >
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!found.length && <p className="p-4 text-muted-foreground">No matching rows.</p>}
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span className="mr-auto">
          {found.length
            ? `${page * 100 + 1}–${Math.min(page * 100 + 100, found.length)} of ${found.length} rows`
            : '0 rows'}
        </span>
        <Button variant="outline" size="sm" disabled={!page} onClick={() => go(page - 1)}>
          Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={page * 100 + 100 >= found.length}
          onClick={() => go(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  )
}

function TextView({ url, diff = false }: { url: string; diff?: boolean }) {
  const { data, error } = useResult(url, readText)
  if (data === undefined) return <p role="status">{error || 'Loading…'}</p>
  return (
    <pre className="max-h-[60vh] overflow-auto rounded-lg border bg-muted/40 p-4 text-xs leading-5">
      {diff
        ? data
          ? data.split('\n').map((line, i) => (
              <span
                key={i}
                className={
                  line.startsWith('+')
                    ? 'bg-success-bg text-[var(--success-text)]'
                    : line.startsWith('-')
                      ? 'bg-destructive/10 text-destructive'
                      : line.startsWith('@@')
                        ? 'text-primary'
                        : ''
                }
              >
                {line + '\n'}
              </span>
            ))
          : 'No differences.'
        : data}
    </pre>
  )
}

function Compare({
  base,
  path,
  url,
  run,
}: {
  base: string
  path: string
  url: string
  run: Detail
}) {
  const [page, go] = useState(0)
  const [id, choose] = useState('')
  const [file, pick] = useState('')
  const { data: history, error } = useResult(base + '&page=' + page, readJSON)
  const older = history?.history.find(
    (h) => h.created < run.created && ['success', 'partial'].includes(h.status),
  )
  const target = id || older?.id || history?.history[0]?.id
  const { data: detail, error: readError } = useResult(
    target ? base + '&id=' + target : '',
    readJSON,
  )
  const choices = detail?.selected?.files?.filter((p) => p.endsWith('.txt')) || []
  const previous = file || (choices.includes(path) ? path : '')
  const index = detail?.selected?.files?.indexOf(previous) ?? -1
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Compare an earlier or different file (−) with the selected backup (+).
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          <span className={LABEL_CLS}>Compare against</span>
          <select
            value={target || ''}
            className={SELECT_CLS}
            onChange={(e) => {
              choose(e.target.value)
              pick('')
            }}
          >
            {history?.history.map((h) => (
              <option key={h.id} value={h.id}>
                {timestamp(h.created, history.zone)} · {h.status}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className={LABEL_CLS}>Reference file</span>
          <select className={SELECT_CLS} value={previous} onChange={(e) => pick(e.target.value)}>
            <option value="">{choices.length ? 'Choose a file' : 'No text backups'}</option>
            {choices.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
      </div>
      {(page > 0 || history?.more) && (
        <div className="flex gap-2">
          {[-1, 1].map((d) => (
            <Button
              variant="outline"
              size="sm"
              key={d}
              disabled={d < 0 ? !page : !history?.more}
              onClick={() => {
                go(page + d)
                choose('')
                pick('')
              }}
            >
              {d < 0 ? 'Newer' : 'Older'} runs
            </Button>
          ))}
        </div>
      )}
      {error || readError}
      {index >= 0 && <TextView diff url={url + '&against=' + target + '&other=' + index} />}
    </div>
  )
}

function BackupTree({
  base,
  run,
  open,
}: {
  base: string
  run: Detail
  open: (file: string) => void
}) {
  const files = run.files || []
  const failed = files.indexOf('failed-hosts.xlsx')
  const legacy = useResult(
    !run.nodes && failed >= 0 ? base + '&id=' + run.id + '&file=' + failed : '',
    readBook,
  )
  const groups = run.nodes ?? readLegacyNodes(files, legacy.data)
  const paths = new Set(files)
  const archives = new Map(
    files.filter((p) => p.startsWith('APIC/')).map((p) => [p.split('/').slice(0, 3).join('/'), p]),
  )
  return (
    <div className="space-y-2">
      {legacy.error && <p role="alert">{legacy.error}</p>}
      {[true, false].map((success) => {
        const total = Object.values(run.groups ?? {}).reduce(
          (sum, c) => sum + (success ? c.success : c.failed),
          0,
        )
        return (
          <details key={String(success)} className="rounded-lg border" open={!success && total > 0}>
            <summary className="cursor-pointer px-4 py-3 font-medium">
              {success ? 'Successful' : 'Failed'} · {total}
            </summary>
            {Object.entries(groups).map(([group, nodes]) => {
              const matching = nodes.filter((n) => n.success === success)
              if (!matching.length) return null
              return (
                <details key={group} className="border-t pl-5">
                  <summary className="cursor-pointer p-2">
                    {group} · {matching.length}
                  </summary>
                  <ul className="max-h-64 overflow-y-auto text-xs">
                    {matching.map((node) => {
                      const stem = [group, node.site, node.file].join('/')
                      const path = group === 'APIC' ? archives.get(stem) : stem + '.txt'
                      const label = [node.site, node.name, node.ip].filter(Boolean).join(' · ')
                      return (
                        <li key={stem} className="border-t px-5 py-2 break-all">
                          {success && path && paths.has(path) ? (
                            <button
                              className="text-left text-primary underline"
                              onClick={() => open(path)}
                            >
                              {label}
                            </button>
                          ) : (
                            label
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </details>
              )
            })}
          </details>
        )
      })}
    </div>
  )
}

function readLegacyNodes(files: string[], book?: Awaited<ReturnType<typeof readBook>>) {
  const groups: Record<string, BackupNode[]> = {}
  for (const path of files) {
    const [group, site, filename] = path.split('/')
    if (!filename || !['DC', 'HO', 'Branch', 'APIC'].includes(group)) continue
    const name = filename.replace(/\.txt$/, '')
    ;(groups[group] ??= []).push({ site, name, ip: '', success: true, file: name })
  }
  for (const sheet of book?.names ?? []) {
    for (const [group, site, name, ip] of book!.rows(sheet).slice(1)) {
      if (!['DC', 'HO', 'Branch', 'APIC'].includes(group)) continue
      ;(groups[group] ??= []).push({ site, name, ip, success: false, file: name })
    }
  }
  return groups
}

const MAIN_REPORTS = [
  'branch-audit.xlsx',
  'branches.xlsx',
  'cutover.xlsx',
  'security-advisories.xlsx',
  'wlc-checklist.xlsx',
]

export function Viewer({ base, run }: { base: string; run: Detail }) {
  const [filter, search] = useState('')
  const [choice, choose] = useState('')
  const [diff, compare] = useState(false)
  const files = run.files || []
  const matches = files.filter((file) => file.toLowerCase().includes(filter.toLowerCase()))
  const path = matches.includes(choice)
    ? choice
    : (matches.find((p) => MAIN_REPORTS.includes(p)) ??
      matches.find((p) => p === 'failed-hosts.xlsx') ??
      matches.find(
        (p) => p.startsWith('health-') || p.endsWith('_INTERFACES.xlsx') || p.endsWith('.txt'),
      ) ??
      matches[0])
  const url = base + '&id=' + run.id + '&file=' + files.indexOf(path)
  return (
    <section className={panel + ' min-w-0 space-y-4 p-5 text-sm'}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto font-semibold">
          Results <span className="text-muted-foreground">· {files.length} files</span>
        </h2>
        {path?.endsWith('.txt') && (
          <Button variant={diff ? 'secondary' : 'outline'} size="sm" onClick={() => compare(!diff)}>
            <IconArrowsDiff />
            {diff ? 'View file' : 'Compare'}
          </Button>
        )}
        {path && (
          <Button asChild size="sm" variant="outline">
            <a download href={url}>
              <IconDownload /> Download
            </a>
          </Button>
        )}
      </div>
      {base.endsWith('feature=backup') && (
        <BackupTree
          base={base}
          run={run}
          open={(file) => {
            search('')
            choose(file)
            compare(false)
          }}
        />
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        {files.length > 4 && (
          <input
            aria-label="Find a file"
            placeholder="Filter files…"
            className={INPUT_CLS + ' sm:max-w-48'}
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        )}
        <select
          className={SELECT_CLS + ' min-w-0'}
          value={path || ''}
          onChange={(e) => choose(e.target.value)}
          aria-label="Result file"
        >
          {matches.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </div>
      {!path ? (
        <p>No matches.</p>
      ) : path.endsWith('.xlsx') ? (
        <Workbook key={url} url={url} />
      ) : path.endsWith('.txt') ? (
        diff ? (
          <Compare key={url} base={base} path={path} url={url} run={run} />
        ) : (
          <TextView url={url} />
        )
      ) : (
        <p className="text-muted-foreground">
          Download the {path.endsWith('.docx') ? 'document' : 'archive'} to open it locally.
        </p>
      )}
    </section>
  )
}
