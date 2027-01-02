import { revalidateTag } from 'next/cache'
import { invalidateInventoryReads } from '@/lib/inventory/mutation'
import { autoEnroll } from '@/lib/inventory/collection/mutation'
import { drainInventoryJobs } from '@/lib/inventory/sources/worker'
import { recordAudit } from '@/lib/audit'
import { decrypt } from '@/lib/crypto'
import { isAuthorized, summarizeResults } from '@/lib/apic/cron-resync'
import { claimNextDueSchedule, finalizeSchedule } from '@/lib/apic/schedule-claim'
import { resyncHost } from '@/lib/apic/resync-host'
import { buildScheduledResyncAudit } from '@/lib/apic/resync-audit'
import type { HostResult } from '@/lib/apic/cron-resync'

/** Safety valve: never work through more than this many schedules in one tick. */
const MAX_PER_TICK = 20

export async function POST(request: Request) {
  const token = process.env.SCHEDULER_TOKEN
  if (!token) {
    return Response.json({ error: 'Scheduler endpoint is not configured' }, { status: 503 })
  }
  if (!isAuthorized(request.headers.get('authorization'), token)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let inventory: { completed: number; failed: number } | { error: string }
  try {
    inventory = await drainInventoryJobs()
  } catch (error) {
    console.error('[tick] inventory drain failed', error)
    inventory = { error: 'Inventory worker failed; inspect server logs.' }
  }

  let enrolled: number | null = null
  try {
    enrolled = await autoEnroll()
    if (enrolled) {
      invalidateInventoryReads()
      revalidateTag('legacy-devices:all', { expire: 0 })
    }
  } catch {
    console.error('[tick] Collection enrollment failed')
  }
  const results: Array<{ apicHostId: string; host: string; status: string }> = []

  for (let i = 0; i < MAX_PER_TICK; i += 1) {
    const claimed = await claimNextDueSchedule()
    if (!claimed) break

    let status: 'success' | 'partial' | 'failure' = 'failure'
    let detail = ''
    let hostResult: HostResult = { apicHostId: claimed.apicHostId, host: claimed.hostName }
    let finalizationError: string | undefined

    try {
      // A single undecryptable row must not stop the other hosts.
      let username: string
      let password: string
      try {
        username = decrypt(claimed.encUsername)
        password = decrypt(claimed.encPassword)
      } catch {
        detail = 'Credential decryption failed — re-enter the credentials for this host'
        hostResult.error = detail
        continue
      }

      hostResult = await resyncHost({
        apicHostId: claimed.apicHostId,
        hostName: claimed.hostName,
        host: claimed.host,
        username,
        password,
      })
      status = summarizeResults([hostResult])
      detail = describeResult(hostResult)
    } catch (err) {
      detail = err instanceof Error ? err.message : 'Scheduled resync failed'
      hostResult.error = detail
    } finally {
      // A vanished row (host deleted mid-run → ON DELETE CASCADE) must not abort the whole tick.
      try {
        await finalizeSchedule({
          id: claimed.id,
          status,
          detail,
        })
      } catch (err) {
        console.error('[tick] failed to finalize schedule', claimed.id, err)
        finalizationError =
          'Failed to finalize schedule — the claim will be released after the stale window'
      }
      await recordAudit(buildScheduledResyncAudit(claimed, hostResult, finalizationError))
    }

    results.push({ apicHostId: claimed.apicHostId, host: claimed.hostName, status })
  }

  return Response.json({ ran: results.length, results, inventory, enrolled })
}

// Note: HostResult also has a host-level `error` string, which is intentionally not
// rendered here — resyncHost() never sets it. It's only populated by /api/cron/resync's
// own bad-input paths (e.g. an unknown apicHostId), which never reach this ticker code path.
function describeResult(result: {
  endpoints?: unknown
  interfaces?: unknown
  nodes?: unknown
  epgs?: unknown
}): string {
  const parts: string[] = []
  for (const [name, value] of Object.entries(result)) {
    if (!value || typeof value !== 'object') continue
    if ('error' in value) {
      const error = (value as { error: string }).error
      parts.push(`${name}: ${error || 'unknown error'}`)
    } else if ('synced' in value) {
      parts.push(`${name}: ${(value as { synced: number }).synced}`)
    }
  }
  return parts.join('; ')
}
