'use server'
import { revalidateTag } from 'next/cache'
import { requireAdmin } from '@/lib/auth'
import { invalidateInventoryReads } from '../mutation'
import { ReviewError, ensure, stale } from '../reconciliation/validation'
import { manageCollection } from './mutation'
import { command, titles } from './model'
import { preview, resolve } from './resolve'
import { prisma } from '@/lib/prisma'
import { state } from './query'
import { ZodError } from 'zod'

function failure(e: unknown) {
  return {
    ok: false as const,
    message:
      e instanceof ReviewError
        ? e.message
        : e instanceof ZodError
          ? 'Check the input for ' + e.issues[0].path.join(' / ')
          : 'Unable to save. Check for duplicate names, existing policies or records in use.',
  }
}
export async function saveCollection(input: unknown) {
  const actor = await requireAdmin()
  try {
    const count = await manageCollection(actor, input)
    invalidateInventoryReads()
    revalidateTag('legacy-devices:all', { expire: 0 })
    return { ok: true as const, count }
  } catch (e) {
    return failure(e)
  }
}

export async function reviewMove(token: string, input: unknown) {
  await requireAdmin()
  try {
    const c = command.parse(input)
    ensure(c.action === 'move', stale)
    const s = await prisma.$transaction((tx) => state(tx), {
      isolationLevel: 'RepeatableRead',
      timeout: 30000,
    })
    const plan = preview(s)
    ensure(token === plan.token, stale)
    const d = s.devices.find((d) => d.id === c.managed)
    ensure(d && s.zones.some((z) => z.id === c.zone), stale)
    const label = (zone: string) => s.zones.find((z) => z.id === zone)?.name
    const heading =
      d.name +
      ' · ' +
      label(d.zone) +
      ' / ' +
      (d.ip ?? 'No IP') +
      ' → ' +
      label(c.zone) +
      ' / ' +
      c.ip
    const summary = (r: (typeof plan.rows)[number]) =>
      [
        s.policies.find((p) => p.id === r.policy)?.name ?? 'No policy',
        s.credentials.find((p) => p.id === r.credential)?.name ?? 'No credential',
        r.workers.join(', ') || 'No worker',
        r.issue || r.state,
      ].join(' · ')
    const current = plan.rows.filter((r) => r.managed === c.managed)
    const destination = resolve({
      ...s,
      devices: s.devices.map((device) =>
        device.id === d.id ? { ...device, zone: c.zone, ip: c.ip } : device,
      ),
    }).filter((r) => r.managed === d.id)
    return {
      ok: true as const,
      heading,
      lines: destination.map(
        (r, i) => titles[r.service] + ' — ' + summary(current[i]) + ' → ' + summary(r),
      ),
    }
  } catch (e) {
    return failure(e)
  }
}
