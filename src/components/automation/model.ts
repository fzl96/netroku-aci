export type Settings = {
  workers: Record<string, number>
  counts: Record<string, number>
  cadence: string
  time: string
  weekday: number
  minutes: number
  root: string
  folder: string
  webex: string
  ready: boolean
  customSaved: boolean
}
export type Run = { id: string; created: number; status: string; week?: number }
export type BackupNode = { site: string; name: string; ip: string; success: boolean; file: string }
export type Detail = Run & {
  nodes?: Record<string, BackupNode[]>
  folder: string
  error?: string
  files?: string[]
  groups?: Record<string, { success: number; failed: number }>
  snapshotWarnings?: string[]
  metrics?: Record<string, number>
  baseline?: string
  webex?: string
}
export type State = {
  settings: Settings
  configured: boolean
  busy: boolean
  healthWorkers?: Record<string, number>
  healthCounts?: Record<string, number>
  otherBusy?: boolean
  due: number | null
  zone: string
  roots: string[]
  formats: Record<string, string>
  history: Run[]
  month?: string
  months?: string[]
  more: boolean
  selected: Detail | null
}

export function timestamp(seconds: number, zone: string) {
  return new Date(seconds * 1000).toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: zone,
  })
}

export async function request(url: string, options?: RequestInit) {
  const response = await fetch(url, { cache: 'no-store', ...options })
  if (response.redirected) throw new Error('Your session expired. Sign in again.')
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error || 'Request failed. Check your connection and try again.')
  }
  return response
}
export const panel = 'rounded-xl border bg-card shadow-sm'
export const warning =
  'rounded-lg border border-warning-border bg-warning-bg px-4 py-3 text-sm text-[var(--warning-text)]'
