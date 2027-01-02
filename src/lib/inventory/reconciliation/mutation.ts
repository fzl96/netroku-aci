import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { registry, type Tx } from '../foundation/registry'
import { serialKey } from '../sources/identity'
import { lockInventory } from '../sources/locking'
import { dateFilter, livePlan, historicalPlan } from './query'
import { ensure, stale } from './validation'
import { merge, previewMerge } from './merge'
import { approval, approve, complete } from './replacement'

const id = z.string().min(1).max(256)
const pair = z.object({ entity: z.enum(['device', 'managed']), old: id, keep: id })
const selection = { token: id, ids: z.array(id).min(1).max(10000), owner: id.optional() }
const command = z.object({
  reason: z.string().trim().min(1).max(500),
  ticket: z.string().trim().max(128).default(''),
  change: z.discriminatedUnion('action', [
    z.object({ action: z.literal('live'), ...selection }),
    z.object({
      action: z.literal('history'),
      ...selection,
      range: z
        .object({ from: z.iso.date().optional(), through: z.iso.date().optional() })
        .default({}),
    }),
    z.object({ action: z.literal('unlink'), id, token: id }),
    z.object({ action: z.literal('merge'), pair, token: id }),
    approval,
    z.object({ action: z.literal('cancel'), id }),
    z.object({
      action: z.literal('complete'),
      id,
      serial: id,
      member: z.number().int().positive(),
    }),
  ]),
})
type Actor = { id: string; role: string; userName: string }
export async function inspectMerge(actor: Actor, input: unknown) {
  ensure(actor.role === 'admin', 'Administrator access required.')
  return prisma.$transaction((tx) => previewMerge(tx, pair.parse(input)), {
    isolationLevel: 'RepeatableRead',
    timeout: 30000,
  })
}
async function apply(tx: Tx, c: z.infer<typeof command>['change']) {
  if (c.action === 'approve') {
    await approve(tx, c)
    return 1
  }
  if (c.action === 'cancel')
    return tx.$executeRaw`UPDATE inventory.replacement SET state='Cancelled' WHERE id=${c.id} AND state='Approved'`
  if (c.action === 'complete') {
    await complete(tx, c.id, c.serial, c.member)
    return 1
  }
  if (c.action === 'merge') {
    await merge(tx, c.pair, c.token)
    return 1
  }
  if (c.action === 'history') {
    // Snapshot the candidate set once. Avoid rescanning the growing owner table during insertion.
    await tx.$executeRaw`CREATE TEMP TABLE review_captures ON COMMIT DROP AS SELECT * FROM inventory.unowned ${dateFilter(c.range)}`
    await tx.$executeRaw`ANALYZE pg_temp.review_captures`
    const plan = await historicalPlan(tx, c.range, true)
    ensure(plan.token === c.token, stale)
    const selected = new Set(c.ids)
    const rows = plan.rows.filter((r) => selected.has(r.id))
    ensure(rows.length === c.ids.length && (!c.owner || rows.length === 1), stale)
    const batch = rows.map((r) => {
      ensure(r.owner || c.owner, 'Choose a historical owner.')
      return { ...r, target: c.owner || r.owner, basis: c.owner ? 'Manual review' : r.basis }
    })
    const count =
      await tx.$executeRaw`WITH batch AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
   x(ref text,name text,owner text,target text,basis text,ambiguous bool))
   INSERT INTO inventory.capture_owner(capture,managed,asset,basis)
   SELECT u.id,b.target,hw.asset,b.basis FROM pg_temp.review_captures u JOIN batch b ON b.ref=u.device AND b.name=u.name
    AND b.owner IS NOT DISTINCT FROM u.candidate AND b.ambiguous=u.ambiguous
   LEFT JOIN LATERAL (SELECT CASE WHEN count(*)=1 THEN min(a.asset) END asset FROM inventory.assignment a JOIN device d ON d.id=a.asset
    WHERE (a.managed=b.target OR a.managed IN(SELECT old_id FROM inventory.redirect WHERE entity='managed' AND survivor=b.target)) AND a.started<=coalesce(u.archive_date::timestamp AT TIME ZONE 'Asia/Jakarta',u.collected)
    AND (a.ended IS NULL OR CASE WHEN u.archive_date IS NULL THEN a.ended>u.collected
    ELSE a.ended>=(u.archive_date+1)::timestamp AT TIME ZONE 'Asia/Jakarta' END)
    AND (u.serial IS NULL OR lower(trim(d."serialNumber"))=lower(trim(u.serial)))) hw ON true
   WHERE NOT EXISTS(SELECT FROM inventory.redirect WHERE entity='managed' AND old_id=b.target)`
    ensure(count === rows.reduce((n, r) => n + r.count, 0), stale)
    await tx.$executeRaw`INSERT INTO inventory.event(actor,source,entity,target,current_value,reason,ticket)
   SELECT current_setting('inventory.actor'),'history','capture_owner',x.target,to_jsonb(x),current_setting('inventory.reason'),current_setting('inventory.ticket')
   FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) x(target text,ref text,basis text,count int,first text,last text)`
    return count
  }
  const data = await registry(tx)
  const plan = await livePlan(tx, data)
  ensure(plan.token === c.token, stale)
  if (c.action === 'unlink') {
    const row = plan.rows.find((r) => r.id === c.id)
    ensure(row?.linked, stale)
    const [bound] = await tx.$queryRaw<
      { ref: string }[]
    >`SELECT ref FROM collection.enrollment WHERE managed=${row.linked} AND ref=${row.ref} AND CASE WHEN service='legacy' THEN 'LEGACY' ELSE 'BACKUP' END=${row.kind}`
    ensure(
      !bound,
      'This link is managed by Inventory collection. Pause and release its enrollment first.',
    )
    return tx.$executeRaw`DELETE FROM inventory.relationship WHERE kind=${row.kind} AND ref=${row.ref}`
  }
  const selected = new Set(c.ids)
  const rows = plan.rows.filter((r) => selected.has(r.id))
  ensure(rows.length === c.ids.length, stale)
  if (c.owner)
    ensure(
      rows.length === 1 &&
        data.managed.some((m) => m.id === c.owner && m.status !== 'DECOMMISSIONED'),
      'Choose an active managed device.',
    )
  const created = new Map<string, { id: string; name: string; ip: string }>()
  const links = rows.map((r) => {
    ensure(!r.linked, 'Unlink existing evidence first.')
    if (c.owner) {
      ensure(!r.asset && !r.stack && !r.conflict, 'Resolve conflicting hardware links first.')
      const target = data.managed.find((m) => m.id === c.owner)!
      const serial = serialKey(r.serial)
      const hardware = serial ? data.assets.filter((a) => serialKey(a.serial) === serial) : []
      ensure(
        !serial ||
          (!hardware.length && !target.members.length) ||
          (hardware.length === 1 && hardware[0].managed === target.id),
        'Resolve the observed serial before linking this device.',
      )
    } else
      ensure(
        r.status === 'Ready' || r.status === 'Create',
        'Review unresolved records individually.',
      )
    if (!c.owner && r.status === 'Create' && r.ip && !created.has(r.ip))
      created.set(r.ip, { id: randomUUID(), name: r.name.trim(), ip: r.ip })
    const managed = c.owner || r.owner || (r.ip && created.get(r.ip)?.id)
    ensure(managed, stale)
    return { kind: r.kind, ref: r.ref, managed, basis: c.owner ? 'Manual review' : r.basis }
  })
  if (created.size)
    await tx.$executeRaw`INSERT INTO inventory.managed(id,name,kind,ip,status)
 SELECT id,name,'Standalone',ip::inet,'ACTIVE' FROM jsonb_to_recordset(${JSON.stringify([...created.values()])}::jsonb) t(id text,name text,ip text)`
  return tx.$executeRaw`INSERT INTO inventory.relationship(kind,ref,managed,basis)
 SELECT * FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb) t(kind text,ref text,managed text,basis text)`
}
export async function reconcile(actor: Actor, input: unknown) {
  ensure(actor.role === 'admin', 'Administrator access required.')
  const { reason, ticket, change } = command.parse(input)
  return prisma.$transaction(
    async (tx) => {
      await lockInventory(tx, actor, change.action, reason, ticket)
      const count = await apply(tx, change)
      ensure(count, stale)
      return count
    },
    { timeout: 90000, maxWait: 10000, isolationLevel: 'RepeatableRead' },
  )
}
