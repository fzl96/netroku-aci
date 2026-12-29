import type { z } from 'zod'
import type { AuditAction } from '@/lib/audit'
import { recordLegacyRunAudit } from './run-audit'
import { invalidateLegacyDeviceReads } from '@/lib/legacy/devices/mutation'
import { isLegacyIngestAuthorized } from './auth'
import { isLegacyWorkerAuthorized } from '@/lib/legacy/collection/worker-auth'
import {
  CollectionLeaseExpiredError,
  ConfigIngestConflictError,
  IdempotencyConflictError,
  legacyWorkerDb,
  type LegacyDb,
  type LegacyIngestResult,
} from './common'

interface RoutePayload {
  run_id: string
  device: { site: string; hostname: string }
}

interface RouteDependencies {
  token?: string
  allowWorker?: boolean
  audit?: typeof recordLegacyRunAudit
  /** Expires the purpose caches this payload invalidates. Defaults to the
   *  device reads that every legacy feature payload touches. */
  invalidateReads?: () => void
}

function collectionTooLarge(error: z.ZodError): boolean {
  return error.issues.some(
    (issue) =>
      issue.code === 'too_big' &&
      ['logs', 'interfaces', 'endpoints', 'configuration'].includes(String(issue.path[0])),
  )
}

function invalidPayloadMessage(error: z.ZodError): string {
  const issue = error.issues[0]
  if (!issue) return 'Invalid payload'
  const path = issue.path.join('.') || 'payload'
  // Schema paths and codes contain no submitted values. Configuration's custom
  // reason comes from our parser's fixed messages, never from raw config text.
  const reason = issue.code === 'custom' && path === 'configuration' ? issue.message : issue.code
  return `Invalid payload (${path}): ${reason}`
}

export async function handleLegacyIngestRequest<T extends RoutePayload>(
  request: Request,
  schema: z.ZodType<T>,
  ingest: (payload: T, db?: LegacyDb) => Promise<LegacyIngestResult>,
  action: AuditAction,
  dependencies: RouteDependencies = {},
): Promise<Response> {
  const token = Object.prototype.hasOwnProperty.call(dependencies, 'token')
    ? dependencies.token
    : process.env.LEGACY_INGEST_TOKEN
  const worker = dependencies.allowWorker && isLegacyWorkerAuthorized(request)
  if (!worker) {
    if (!token) {
      return Response.json({ error: 'Legacy ingestion is not configured' }, { status: 503 })
    }
    if (!isLegacyIngestAuthorized(request.headers.get('authorization'), token)) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Invalid request body' }, { status: 400 })
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const tooLarge = collectionTooLarge(parsed.error)
    return Response.json(
      { error: tooLarge ? 'Collection limit exceeded' : invalidPayloadMessage(parsed.error) },
      { status: tooLarge ? 413 : 422 },
    )
  }

  try {
    const result = await ingest(
      parsed.data,
      worker ? legacyWorkerDb(parsed.data.run_id) : undefined,
    )
    // A cache-expiry failure must not turn a committed ingestion into a 500.
    try {
      ;(dependencies.invalidateReads ?? invalidateLegacyDeviceReads)()
    } catch (error) {
      console.error('[legacy-ingest] failed to expire cached reads', error)
    }
    await (dependencies.audit ?? recordLegacyRunAudit)({
      runId: parsed.data.run_id,
      device: parsed.data.device,
      action,
      result,
    })
    return Response.json(result, { status: result.duplicate ? 200 : 201 })
  } catch (error) {
    if (error instanceof CollectionLeaseExpiredError) {
      return Response.json({ error: 'Collection run is no longer active' }, { status: 409 })
    }
    await (dependencies.audit ?? recordLegacyRunAudit)({
      runId: parsed.data.run_id,
      device: parsed.data.device,
      action,
      error:
        error instanceof IdempotencyConflictError || error instanceof ConfigIngestConflictError
          ? error.message
          : 'Legacy ingestion failed',
    })
    if (error instanceof IdempotencyConflictError || error instanceof ConfigIngestConflictError) {
      return Response.json({ error: error.message }, { status: 409 })
    }
    return Response.json({ error: 'Legacy ingestion failed' }, { status: 500 })
  }
}
