'use client'

import { useId, useState } from 'react'
import { IconFileUpload } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  COLLECTION_MODES,
  DEVICE_CSV_COLUMNS,
  MAX_ARP_FILES,
  MAX_CSV_BYTES,
  MAX_UPLOAD_BYTES,
  type ArpImportPreview,
  type CollectionStatus,
  type DeviceImportPreview,
} from '@/lib/legacy/collection/contract'
import { requestLegacyCollection } from './collection-request'

type UploadKind = 'devices' | 'arp'
type Preview =
  { kind: 'devices'; data: DeviceImportPreview } | { kind: 'arp'; data: ArpImportPreview }

const template =
  'data:text/csv;charset=utf-8,' + encodeURIComponent(DEVICE_CSV_COLUMNS.join(',') + '\n')

async function readText(file: File) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new Error(`${file.name} could not be read as UTF-8 text.`)
  }
}

export function LegacyCollectionUpload({
  kind,
  onApplied,
}: {
  kind: UploadKind
  onApplied: (status: CollectionStatus) => void
}) {
  const inputId = useId()
  const [open, setOpen] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const deviceUpload = kind === 'devices'
  const title = deviceUpload ? 'Import devices' : 'Upload F5 ARP files'

  function selectFiles(selected: File[]) {
    setPreview(null)
    setError('')
    if (deviceUpload && (selected.length > 1 || (selected[0]?.size ?? 0) > MAX_CSV_BYTES)) {
      setFiles([])
      setError('Choose one CSV file up to 1 MB.')
      return
    }
    if (
      selected.length > MAX_ARP_FILES ||
      selected.reduce((sum, file) => sum + file.size, 0) >= MAX_UPLOAD_BYTES
    ) {
      setFiles([])
      setError(`Choose up to ${MAX_ARP_FILES} files totaling less than 8 MB.`)
      return
    }
    setFiles(selected)
  }

  async function submit(apply: boolean) {
    setPending(true)
    setError('')
    try {
      const payload = deviceUpload
        ? { action: 'devices', apply, csv: await readText(files[0]) }
        : {
            action: 'arp',
            apply,
            files: await Promise.all(
              files.map(async (file) => ({ name: file.name, text: await readText(file) })),
            ),
          }
      if (apply) {
        const status = await requestLegacyCollection<CollectionStatus>(payload)
        onApplied(status)
        setOpen(false)
        selectFiles([])
      } else if (deviceUpload) {
        setPreview({
          kind: 'devices',
          data: await requestLegacyCollection<DeviceImportPreview>(payload),
        })
      } else {
        setPreview({ kind: 'arp', data: await requestLegacyCollection<ArpImportPreview>(payload) })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to upload files.')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return
        setOpen(next)
        if (!next) selectFiles([])
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault()
            if (pending) return
            selectFiles(Array.from(event.dataTransfer.files))
            setOpen(true)
          }}
        >
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {deviceUpload
              ? 'Add devices or update their login and collection mode by site and hostname.'
              : 'Upload the complete set of F5 ARP text exports. The next run uses this set for endpoint IPs.'}
          </DialogDescription>
        </DialogHeader>
        {deviceUpload && (
          <div className="space-y-1 text-xs text-muted-foreground">
            <a
              className="font-medium text-primary underline underline-offset-4"
              href={template}
              download="legacy-devices.csv"
            >
              Download CSV template
            </a>
            <p>
              Use <code>cisco_ios</code>, <code>cisco_xe</code>, or <code>cisco_nxos</code> for
              device type and <code>monitor</code>, <code>endpoint</code>, or <code>all</code> for
              mode.
            </p>
          </div>
        )}
        <label
          htmlFor={inputId}
          className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-border p-5 text-center text-sm text-muted-foreground hover:bg-muted/40 has-focus-visible:ring-2 has-focus-visible:ring-ring"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault()
            if (!pending) selectFiles(Array.from(event.dataTransfer.files))
          }}
        >
          <IconFileUpload size={22} aria-hidden />
          <span>
            {files.length ? files.map((file) => file.name).join(', ') : 'Drop files here or browse'}
          </span>
          <input
            id={inputId}
            type="file"
            className="sr-only"
            accept={deviceUpload ? '.csv' : '.txt'}
            multiple={!deviceUpload}
            disabled={pending}
            onChange={(event) => {
              selectFiles(Array.from(event.currentTarget.files ?? []))
              event.currentTarget.value = ''
            }}
          />
        </label>
        {preview?.kind === 'devices' && (
          <div className="space-y-2">
            <p className="text-xs font-medium">
              {preview.data.added} new · {preview.data.updated} existing
            </p>
            <ul className="max-h-44 divide-y overflow-auto rounded-lg border px-3 text-xs">
              {preview.data.rows.map((row) => (
                <li
                  key={JSON.stringify([row.site, row.hostname])}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 py-2"
                >
                  <span>
                    {row.hostname} · {row.site}{' '}
                    <span className="font-mono text-muted-foreground">{row.managementIp}</span>
                  </span>
                  <span className="text-muted-foreground">{COLLECTION_MODES[row.mode]}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {preview?.kind === 'arp' && (
          <div className="space-y-2 text-xs">
            <p className="font-medium">
              {preview.data.files} files · {preview.data.entries} MAC-to-IP mappings
            </p>
            {preview.data.conflictCount > 0 && (
              <>
                <p>
                  {preview.data.conflictCount} conflicting entries. Later entries in filename and
                  line order take precedence.
                </p>
                <ul className="max-h-44 divide-y overflow-auto rounded-lg border px-3">
                  {preview.data.conflicts.map((entry, index) => (
                    <li key={index} className="py-2">
                      <span className="font-mono">
                        {entry.mac} · {entry.previous} → {entry.ip}
                      </span>
                      <span className="ml-2 text-muted-foreground">{entry.file}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              setOpen(false)
              selectFiles([])
            }}
          >
            Cancel
          </Button>
          <Button disabled={pending || !files.length} onClick={() => void submit(Boolean(preview))}>
            {pending
              ? 'Processing…'
              : preview
                ? deviceUpload
                  ? 'Apply import'
                  : 'Replace ARP set'
                : 'Preview'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
