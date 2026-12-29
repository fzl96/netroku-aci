import { z } from 'zod'

export const DEVICE_CSV_COLUMNS = [
  'site',
  'hostname',
  'management_ip',
  'device_type',
  'username',
  'password',
  'mode',
] as const

export const COLLECTION_MODES = {
  monitor: 'Health and interfaces',
  endpoint: 'Endpoints',
  all: 'Health, interfaces, and endpoints',
} as const

export const MIN_INTERVAL_MINUTES = 5
export const MAX_INTERVAL_MINUTES = 10080
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
export const MAX_CSV_BYTES = 1024 * 1024
export const MAX_ARP_FILES = 50

const feature = z.enum(['health', 'interfaces', 'endpoints'])
export const runResultSchema = z.object({
  devices: z.number().int().nonnegative(),
  published: z.number().int().nonnegative(),
  failureCount: z.number().int().nonnegative(),
  failures: z
    .array(
      z.object({
        site: z.string().max(100),
        hostname: z.string().max(200),
        feature,
        reason: z.enum(['credentials', 'connect', 'collect', 'publish', 'arp']),
      }),
    )
    .max(200),
  interrupted: z.boolean().optional(),
})

export type CollectionRunResult = z.infer<typeof runResultSchema>
export type CollectionMode = keyof typeof COLLECTION_MODES

export type CollectionStatus = {
  enabled: boolean
  intervalMinutes: number
  startedAt: string | null
  nextRunAt: string | null
  state: 'idle' | 'queued' | 'running' | 'interrupted'
  managedDevices: number
  arp: { files: number; entries: number; updatedAt: string } | null
  lastRun: (CollectionRunResult & { finishedAt: string }) | null
}

export type DeviceImportPreview = {
  added: number
  updated: number
  rows: Array<{ site: string; hostname: string; managementIp: string; mode: CollectionMode }>
}

export type ArpImportPreview = {
  files: number
  entries: number
  conflictCount: number
  conflicts: Array<{ mac: string; previous: string; ip: string; file: string }>
}
