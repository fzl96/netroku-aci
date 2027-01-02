'use server'
import { requireAdmin } from '@/lib/auth'
import { invalidateInventoryReads } from '../mutation'
import { RegistryError, writeRegistry } from './write'
import { ZodError } from 'zod'

export async function commitInventory(input: unknown) {
  const actor = await requireAdmin()
  try {
    const result = await writeRegistry(actor, input)
    invalidateInventoryReads()
    return {
      ok: true as const,
      ...(typeof result === 'number' ? { count: result, href: null } : result),
    }
  } catch (e) {
    let message = 'Could not save. Check the selected site, assignments and unique fields.'
    if (e instanceof RegistryError) message = e.message
    if (e instanceof ZodError) message = e.issues[0].path.join(' / ') + ' · ' + e.issues[0].message
    if (e instanceof Error && e.message.includes('Incompatible hardware'))
      message = 'Move all members of the stack to the same site.'
    return { ok: false as const, message }
  }
}
