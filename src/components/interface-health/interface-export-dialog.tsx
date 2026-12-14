'use client'

import { useState, type FormEvent } from 'react'
import { IconDownload } from '@tabler/icons-react'
import { toast } from 'sonner'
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
import { Input } from '@/components/ui/input'
import {
  DEFAULT_INTERFACE_EXPORT_WEEKS,
  MAX_INTERFACE_EXPORT_WEEKS,
} from '@/lib/interface-health/export-options'
import { CRC_WINDOW_SORT_KEY, type InterfaceHealthPageParams } from '@/lib/interface-health/params'

export function InterfaceExportDialog({ params }: { params: InterfaceHealthPageParams }) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<'current' | 'weekly'>('current')
  const [weeks, setWeeks] = useState(String(DEFAULT_INTERFACE_EXPORT_WEEKS))
  const [exporting, setExporting] = useState(false)

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!params.hostId || exporting) return

    setExporting(true)
    try {
      const sort = params.sort
      const sortParams =
        sort.kind === 'counter'
          ? { sort: sort.sort.key, dir: sort.sort.direction }
          : sort.kind === 'crc-window'
            ? { sort: CRC_WINDOW_SORT_KEY, dir: sort.direction }
            : {}
      const body = {
        scope,
        apicHostId: params.hostId,
        node: params.nodes,
        query: params.query,
        ...(scope === 'weekly'
          ? { weeks: Number(weeks) }
          : { view: params.view, window: params.window, mode: params.counterMode, ...sortParams }),
      }
      const response = await fetch('/api/interfaces/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error ?? 'Export failed')
      }

      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download =
        response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ??
        (scope === 'weekly' ? 'interfaces-weekly.xlsx' : 'interfaces-current.csv')
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Export failed')
    } finally {
      setExporting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(value) => !exporting && setOpen(value)}>
      <DialogTrigger asChild>
        <button
          type="button"
          disabled={!params.hostId || exporting}
          className="flex items-center gap-1.5 rounded-lg border border-border px-3.5 py-2 text-xs font-semibold text-foreground transition-colors enabled:hover:bg-muted disabled:cursor-not-allowed disabled:text-faint"
        >
          <IconDownload size={12} stroke={1.75} />
          Export
        </button>
      </DialogTrigger>
      <DialogContent showCloseButton={!exporting} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Export interfaces</DialogTitle>
          <DialogDescription>
            Choose the data to download for the selected APIC host.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={download} aria-busy={exporting} className="space-y-4">
          <fieldset disabled={exporting} className="space-y-2">
            <legend className="sr-only">Export type</legend>
            <label className="flex items-start gap-3 rounded-lg border border-border p-3 has-checked:border-primary">
              <input
                className="mt-0.5 accent-primary"
                type="radio"
                name="interface-export-scope"
                checked={scope === 'current'}
                onChange={() => setScope('current')}
              />
              <span>
                <span className="block font-medium">Current state (CSV)</span>
                <span className="text-xs text-muted-foreground">
                  All rows matching the current view.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3 rounded-lg border border-border p-3 has-checked:border-primary">
              <input
                className="mt-0.5 accent-primary"
                type="radio"
                name="interface-export-scope"
                checked={scope === 'weekly'}
                onChange={() => setScope('weekly')}
              />
              <span>
                <span className="block font-medium">Weekly state (Excel)</span>
                <span className="text-xs text-muted-foreground">
                  Last recorded state per week, with one sheet per node.
                </span>
              </span>
            </label>
            {scope === 'weekly' && (
              <label className="flex items-center justify-between gap-3 px-1 pt-2">
                Number of weeks
                <Input
                  type="number"
                  min={1}
                  max={MAX_INTERFACE_EXPORT_WEEKS}
                  step={1}
                  required
                  value={weeks}
                  onChange={(event) => setWeeks(event.target.value)}
                  className="w-24"
                />
              </label>
            )}
          </fieldset>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={exporting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!params.hostId || exporting}>
              {exporting ? 'Exporting…' : 'Download'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
