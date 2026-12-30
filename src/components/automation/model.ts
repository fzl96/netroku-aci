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
  options: Option[]
  // Only on features that take typed addresses instead of an inventory file.
  targets?: { key: string; label: string; text: string }[]
  choices?: boolean
  source?: 'manual' | 'dnac'
  discover?: boolean
}
export type AccessState = {
  accounts: { key: string; username: string; saved: boolean }[]
  telnet: boolean
  hosts: string
  dnac: { url: string; username: string; saved: boolean }
  directory: {
    busy: boolean
    note: string
    error: string
    time: number | null
    devices: {
      ip: string
      hostname: string
      kind: string
      model: string
      version: string
      reachable: boolean
      site: string
    }[]
  }
}
export type Option = {
  key: string
  label: string
  help: string
  secret: boolean
  saved: number
  value: string
}
export type CutoverStep = {
  ip: string
  device: string
  name: string
  command: string
  reason?: string
  status?: string
}
export type CutoverBranch = {
  site: string
  name?: string
  position: string
  ready: boolean
  blocked: string[]
  notes: string[]
  devices: { ip: string; hostname: string }[]
  plans: Record<'rollback' | 'rollout', CutoverStep[]>
  digest: string
  // Only on saved branches: when it was checked, and why it needs a new check.
  checked?: number
  recheck?: string
  steps?: CutoverStep[]
  outcome?: string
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
  warnings?: string[]
  mode?: 'check' | 'rollback' | 'rollout'
  requestedBy?: string
  request?: { mode: string }
  progress?: { done: number; total: number } | null
  branches?: CutoverBranch[]
}
export type State = {
  settings: Settings
  configured: boolean
  busy: boolean
  execution?: boolean
  saved?: CutoverBranch[]
  accounts?: boolean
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
