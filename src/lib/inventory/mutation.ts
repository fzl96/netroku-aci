import 'server-only'

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { lockInventory } from './sources/locking'
import { revalidateTag } from 'next/cache'
import { INVENTORY_TAG } from './cache'

/** Every inventory purpose's cached reads share one tag (see `cache.ts`), so
 *  every durable write — in any purpose — expires all of them together. */
export function invalidateInventoryReads(): void {
  revalidateTag(INVENTORY_TAG, { expire: 0 })
}

export function changeLocation<T>(
  actor: { id: string; userName: string },
  change: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return prisma.$transaction(async (tx) => {
    await lockInventory(tx, actor, 'locations')
    return change(tx)
  })
}
