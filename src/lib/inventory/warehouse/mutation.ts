import 'server-only'

import { randomBytes } from 'node:crypto'
import { recordAudit, type AuditAction } from '@/lib/audit'
import { requireAdmin } from '@/lib/auth'
import { decrypt, encrypt } from '@/lib/crypto'
import { prisma } from '@/lib/prisma'
import { changeSchema, SOURCE_URL, translate } from './change'
import { callSource, SourceError, type SourceAccess } from './source'
import { parseStock, type WarehouseStock } from './stock'

const where = { id: 'default' }

async function getSourceAccess(): Promise<SourceAccess | null> {
  const row = await prisma.warehouseSource.findUnique({ where })
  return row ? { url: row.url, token: decrypt(row.encryptedToken) } : null
}

export async function connectSource(input: unknown): Promise<void> {
  const actor = await requireAdmin()
  const url = typeof input === 'string' ? input.trim() : ''
  if (!SOURCE_URL.test(url))
    throw new SourceError(
      'Paste the web app URL. It starts with https://script.google.com/macros/s/.',
    )
  const saved = await prisma.warehouseSource.findUnique({ where })
  if (saved?.pairedAt) throw new SourceError('Disconnect the current stock source first.')
  // Saved before it is sent. If the reply is lost, a second attempt uses the same token.
  // A token is never sent to a different address.
  const token = saved?.url === url ? decrypt(saved.encryptedToken) : randomBytes(32).toString('hex')
  const data = { url, encryptedToken: encrypt(token) }
  await prisma.warehouseSource.upsert({ where, create: data, update: data })
  await callSource({ url, token }, 'pair')
  parseStock(await callSource({ url, token }, 'api_load'))
  await prisma.warehouseSource.update({ where, data: { pairedAt: new Date() } })
  await recordAudit({
    userId: actor.id,
    userName: actor.userName,
    action: 'warehouse.connect',
    target: 'Warehouse stock source',
  })
}

/** Returns false when the source could not be told, so its owner must release the token there. */
export async function disconnectSource(): Promise<boolean> {
  const actor = await requireAdmin()
  const source = await getSourceAccess()
  if (!source) return true
  const released = await callSource(source, 'unpair').then(
    () => true,
    () => false,
  )
  await prisma.warehouseSource.delete({ where })
  await recordAudit({
    userId: actor.id,
    userName: actor.userName,
    action: 'warehouse.disconnect',
    target: 'Warehouse stock source',
    status: released ? 'success' : 'partial',
  })
  return released
}

async function connected() {
  const source = await getSourceAccess()
  if (!source) throw new SourceError('Connect the stock source first.')
  return source
}

export type ChangeResult = {
  stock: WarehouseStock
  readAt: number
  count: number
  batch: string
  warnings: string[]
}

export async function changeStock(input: unknown): Promise<ChangeResult> {
  const actor = await requireAdmin()
  const parsed = changeSchema.safeParse(input)
  if (!parsed.success)
    throw new SourceError(parsed.error.issues[0]?.message ?? 'Check the entered values')
  const { action, ...body } = parsed.data
  const source = await connected()
  const reply = await callSource(source, 'api_act', [action, body], actor.userName)
  const batch = typeof reply.batch === 'string' ? reply.batch : ''
  const count = typeof reply.n === 'number' ? reply.n : 0
  await recordAudit({
    userId: actor.id,
    userName: actor.userName,
    action: `warehouse.${action}` as AuditAction,
    target: action === 'addloc' || action === 'delloc' ? 'Location' : `${count} units`,
    payload: { ...body, batch },
  })
  return {
    stock: parseStock(reply.snap),
    readAt: Date.now(),
    count,
    batch,
    warnings: Array.isArray(reply.warn) ? reply.warn.map((item) => translate(String(item))) : [],
  }
}

export type LabelUnit = { serial: string; model: string }

/** Serial numbers on a label photo, read by the source. The photo is not stored. */
export async function readLabel(input: unknown): Promise<LabelUnit[]> {
  await requireAdmin()
  const photo =
    typeof input === 'string' ? /^data:(image\/jpeg);base64,([\w+/=]+)$/.exec(input) : null
  if (!photo) throw new SourceError('This photo cannot be read.')
  const reply = await callSource(await connected(), 'api_ocr', [photo[2], photo[1]])
  return (Array.isArray(reply.units) ? reply.units : []).map((unit) => ({
    serial: String(unit?.sn ?? ''),
    model: String(unit?.model ?? ''),
  }))
}
