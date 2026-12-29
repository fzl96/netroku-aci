import { legacyHealthPayloadSchema } from '@/lib/schemas/legacy-ingest'
import { ingestLegacyHealth } from '@/lib/legacy-ingest/health'
import { invalidateLegacyHealthReads } from '@/lib/legacy/health/mutation'
import { handleLegacyIngestRequest } from '@/lib/legacy-ingest/route'

export function POST(request: Request) {
  return handleLegacyIngestRequest(
    request,
    legacyHealthPayloadSchema,
    ingestLegacyHealth,
    'ingest.legacy.health',
    { allowWorker: true, invalidateReads: invalidateLegacyHealthReads },
  )
}
