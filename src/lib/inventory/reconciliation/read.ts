import 'server-only'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { authorizeInventoryRead } from '../authorize'
import { registry } from '../foundation/registry'
import { health, livePlan, historicalPlan, replacements, type Range } from './query'

export async function getReconciliation(
  section: 'health' | 'review' | 'live' | 'history',
  dates: Range,
) {
  const admin = (await authorizeInventoryRead()).role === 'admin'
  if (section === 'review' && !admin) return null
  const data = await registry(prisma)
  if (section === 'review')
    return { section, admin, data, plans: await replacements(prisma) } as const
  if (section === 'health')
    return { section, admin, issues: health(data, (await livePlan(prisma, data)).rows) } as const
  const plan =
    section === 'history'
      ? await historicalPlan(prisma, {
          from: z.iso.date().safeParse(dates.from).data,
          through: z.iso.date().safeParse(dates.through).data,
        })
      : await livePlan(prisma, data)
  const choices = data.managed.map(({ id, name, ip, status }) => ({ id, name, ip, status }))
  return { section, admin, plan, choices } as const
}
