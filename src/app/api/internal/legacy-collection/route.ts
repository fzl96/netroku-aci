import { z } from 'zod'
import { runResultSchema } from '@/lib/legacy/collection/contract'
import { claimCollection, finishCollection, renewCollection } from '@/lib/legacy/collection/store'
import { isLegacyWorkerAuthorized } from '@/lib/legacy/collection/worker-auth'

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('claim') }),
  z.object({ action: z.literal('renew'), runId: z.uuid() }),
  z.object({ action: z.literal('finish'), runId: z.uuid(), result: runResultSchema }),
])

export async function POST(request: Request) {
  if (!isLegacyWorkerAuthorized(request)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const body = await request.json().catch(() => null)
  const parsed = actionSchema.safeParse(body)
  if (!parsed.success) return Response.json({ error: 'Invalid worker request' }, { status: 400 })

  const action = parsed.data
  try {
    if (action.action === 'claim') {
      const run = await claimCollection()
      return Response.json({ run }, { headers: { 'Cache-Control': 'no-store' } })
    }
    const accepted =
      action.action === 'renew'
        ? await renewCollection(action.runId)
        : await finishCollection(action.runId, action.result)
    return Response.json({ accepted }, { status: accepted ? 200 : 409 })
  } catch {
    console.error('[legacy-collection] worker request failed')
    return Response.json({ error: 'Unable to process worker request' }, { status: 500 })
  }
}
