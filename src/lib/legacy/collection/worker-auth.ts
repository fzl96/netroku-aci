import { createHmac } from 'node:crypto'
import { isLegacyIngestAuthorized } from '@/lib/legacy-ingest/auth'

export function legacyWorkerToken(): string | null {
  const key = process.env.ENCRYPTION_KEY
  if (!key || !/^[0-9a-f]{64}$/i.test(key)) return null
  return createHmac('sha256', Buffer.from(key, 'hex'))
    .update('netroku-legacy-worker-v1')
    .digest('hex')
}

export function isLegacyWorkerAuthorized(request: Request): boolean {
  const token = legacyWorkerToken()
  return token !== null && isLegacyIngestAuthorized(request.headers.get('authorization'), token)
}
