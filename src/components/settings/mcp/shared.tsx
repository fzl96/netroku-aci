import { toast } from 'sonner'
import type { readPanel } from '@/lib/mcp/actions'
export type Data = Awaited<ReturnType<typeof readPanel>>
export type Token = Data['tokens'][number]
export type Save = (command: unknown) => Promise<boolean>
export const card = 'rounded-xl border border-border bg-card p-5 space-y-4'
export const button =
  'rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-muted disabled:opacity-50'
export const primary =
  'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50'
export const grid = 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3'
export const date = (value: Date | null) => (value ? new Date(value).toLocaleString() : 'Never')
export function status(t: Token) {
  return t.revokedAt
    ? 'Revoked'
    : t.expiresAt && new Date(t.expiresAt) <= new Date()
      ? 'Expired'
      : 'Active'
}
export function Code({ text }: { text: string }) {
  return (
    <div className="relative rounded-lg border border-border bg-muted">
      <button
        type="button"
        className={button + ' absolute top-2 right-2 bg-card'}
        onClick={() =>
          navigator.clipboard.writeText(text).then(
            () => toast.success('Copied'),
            () => toast.error('Select the text to copy it manually'),
          )
        }
      >
        Copy
      </button>
      <pre className="max-h-96 overflow-auto p-4 pr-20 font-mono text-xs leading-relaxed">
        {text}
      </pre>
    </div>
  )
}
