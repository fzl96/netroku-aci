'use server'
import { requireAdmin } from '@/lib/auth'
import { invalidateInventoryReads } from '../mutation'
import { inspectMerge, reconcile } from './mutation'
import { ReviewError } from './validation'
import { ZodError } from 'zod'

function failure(e: unknown) {
  return {
    ok: false as const,
    message:
      e instanceof ReviewError
        ? e.message
        : e instanceof ZodError
          ? e.issues[0].message
          : 'Unable to apply this review. Refresh and check for conflicting or reserved records.',
  }
}
export async function reviewMerge(input: unknown) {
  const actor = await requireAdmin()
  try {
    return { ok: true as const, plan: await inspectMerge(actor, input) }
  } catch (e) {
    return failure(e)
  }
}
export async function applyReview(input: unknown) {
  const actor = await requireAdmin()
  try {
    const count = await reconcile(actor, input)
    invalidateInventoryReads()
    return { ok: true as const, count }
  } catch (e) {
    return failure(e)
  }
}
