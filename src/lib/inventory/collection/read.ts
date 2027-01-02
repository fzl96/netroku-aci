import 'server-only'
import { notFound } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { authorizeInventoryRead } from '../authorize'
import { state } from './query'
import { preview, resolve } from './resolve'

function snapshot() {
  return prisma.$transaction((tx) => state(tx), {
    isolationLevel: 'RepeatableRead',
    timeout: 30000,
  })
}
export async function collectionData() {
  const actor = await authorizeInventoryRead()
  if (actor.role !== 'admin') notFound()
  const data = await snapshot()
  const { token, rows } = preview(data)
  return { token, rows, data: { ...data, sources: [], bindings: [] } }
}
export async function deviceServices(id: string) {
  const actor = await authorizeInventoryRead()
  const s = await snapshot()
  const rows = resolve(s).filter((r) => r.managed === id)
  return {
    admin: actor.role === 'admin',
    rows: rows.map((r) => {
      const p = s.policies.find((p) => p.id === r.policy)
      return {
        service: r.service,
        state: r.state,
        policy: p?.name,
        workers: r.workers,
        frequency:
          r.service === 'legacy'
            ? s.interval + ' min' + (s.scheduled ? '' : ' · schedule paused')
            : p?.enabled
              ? p.hours + ' h'
              : null,
      }
    }),
  }
}
