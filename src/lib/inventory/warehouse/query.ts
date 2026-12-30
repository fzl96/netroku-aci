import 'server-only'

import { requireSession } from '@/lib/auth'
import { decrypt } from '@/lib/crypto'
import { prisma } from '@/lib/prisma'
import { callSource } from './source'
import { parseStock, type WarehouseStock } from './stock'

export type WarehouseResult = { admin: boolean } & (
  | { kind: 'ready'; stock: WarehouseStock; readAt: number }
  | { kind: 'not-connected' }
  | { kind: 'unavailable' }
)

export async function getWarehouseStock(): Promise<WarehouseResult> {
  const user = await requireSession()
  const admin = user.role === 'admin'
  const row = await prisma.warehouseSource.findUnique({ where: { id: 'default' } })
  if (!row?.pairedAt) return { kind: 'not-connected', admin }
  try {
    // Not cached: the sheet also changes outside Netroku, and old stock would look current.
    const source = { url: row.url, token: decrypt(row.encryptedToken) }
    const stock = parseStock(await callSource(source, 'api_load'))
    return { kind: 'ready', admin, stock, readAt: Date.now() }
  } catch (error) {
    // The URL and token must not reach the log.
    console.error('[warehouse] failed to read stock', error instanceof Error ? error.name : '')
    return { kind: 'unavailable', admin }
  }
}
