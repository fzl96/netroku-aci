import { randomUUID } from 'node:crypto'
import { encrypt } from '@/lib/crypto'
import { prisma } from '@/lib/prisma'
import { lockInventory } from '../sources/locking'
import { ensure, stale } from '../reconciliation/validation'
import type { Tx } from '../foundation/registry'
import { command, type Change, type State } from './model'
import { state } from './query'
import { preview, resolve } from './resolve'
import { enroll, existingLogin } from './bridge'
import { z } from 'zod'

type Actor = { id: string; userName: string; role: string }
async function storeProfile(
  tx: Tx,
  c: Extract<Change, { action: 'credential' }>,
  restricted: string | null = null,
) {
  const id = c.id || randomUUID()
  ensure(c.kind === 'password' || !c.enable, 'Only SSH password profiles support enable secrets.')
  ensure(c.kind === 'key' || c.secret.length <= 1024, 'Password exceeds 1,024 characters.')
  if (c.id) {
    const updated =
      await tx.$executeRaw`UPDATE collection.credential SET name=${c.name},kind=${c.kind},elevated=${!!c.enable},revision=revision+1 WHERE id=${id}`
    ensure(updated, stale)
  } else
    await tx.$executeRaw`INSERT INTO collection.credential(id,name,kind,elevated,restricted) VALUES(${id},${c.name},${c.kind},${!!c.enable},${restricted})`
  const encrypted = encrypt(
    JSON.stringify({ id, username: c.username, secret: c.secret, enable: c.enable }),
  )
  await tx.$executeRaw`INSERT INTO collection.secret(credential,ciphertext) VALUES(${id},${encrypted}) ON CONFLICT(credential) DO UPDATE SET ciphertext=excluded.ciphertext`
  return id
}
async function savePolicy(tx: Tx, s: State, c: Extract<Change, { action: 'policy' }>) {
  const id = c.id ?? randomUUID()
  ensure(!c.id || s.policies.some((p) => p.id === id && p.service === c.service), stale)
  ensure(!c.credential || c.managed || c.fleet, 'Default policies cannot supply credentials.')
  ensure(!c.enabled || c.service !== 'legacy' || (c.mode && c.driver), 'Choose a driver and mode.')
  let schedule: string | null = null
  if ((c.enabled || c.profile) && c.service !== 'legacy') {
    ensure(
      s.profiles.some((p) => p.id === c.profile),
      'Select a live command profile.',
    )
    schedule = 'inventory-' + id
    await tx.$executeRaw`INSERT INTO backups.schedule(id,group_name,profile,enabled,zone,minute,hours,concurrency,timeout,retries)
 VALUES(${schedule},${schedule},${c.profile},${c.enabled},${c.timezone},${c.minute},${c.hours},5,60,1)
 ON CONFLICT(id) DO UPDATE SET profile=excluded.profile,enabled=excluded.enabled,zone=excluded.zone,minute=excluded.minute,hours=excluded.hours,updated=now()`
  } else if (c.id && c.service !== 'legacy')
    await tx.$executeRaw`UPDATE backups.schedule SET enabled=false,manual=NULL WHERE id=${'inventory-' + id}`
  await tx.$executeRaw`INSERT INTO collection.policy(id,name,service,managed,fleet,priority,enabled,automatic,credential,driver,mode,schedule,during_maintenance)
 VALUES(${id},${c.name},${c.service},${c.managed},${c.fleet},${c.priority},${c.enabled},false,${c.credential},${c.driver},${c.mode},${schedule},${c.during_maintenance})
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,managed=excluded.managed,fleet=excluded.fleet,priority=excluded.priority,enabled=excluded.enabled,automatic=false,credential=excluded.credential,driver=excluded.driver,mode=excluded.mode,schedule=excluded.schedule,during_maintenance=excluded.during_maintenance`
}
async function apply(
  tx: Tx,
  s: State,
  c: Change,
  rows: ReturnType<typeof resolve>,
): Promise<number> {
  const deviceIds = new Set(s.devices.map((d) => d.id))
  const zoneIds = new Set(s.zones.map((z) => z.id))
  if ('managed' in c && c.managed) ensure(deviceIds.has(c.managed), stale)
  if ('fleet' in c) {
    ensure(!c.fleet || s.fleets.some((g) => g.id === c.fleet), stale)
    ensure(!c.managed || !c.fleet, 'Choose one target.')
  }
  if ('credential' in c && c.credential)
    ensure(
      s.credentials.some(
        (p) => p.id === c.credential && (!p.restricted || p.restricted === c.managed),
      ),
      'This profile belongs to another device.',
    )
  switch (c.action) {
    case 'credential':
      await storeProfile(tx, c)
      break
    case 'importMany':
    case 'import': {
      const ids = c.action === 'import' ? [c.managed] : c.ids
      ensure(new Set(ids).size === ids.length && ids.every((id) => deviceIds.has(id)), stale)
      for (const managed of ids) {
        const refs = s.sources.filter(
          (r) => r.managed === managed && r.configured && r.kind === c.service.toUpperCase(),
        )
        ensure(refs.length === 1, 'Link exactly one configured live target first.')
        const r = refs[0]
        ensure(
          !s.preferences.some((p) => p.managed === managed && p.service === c.service),
          'Remove the existing service override before importing.',
        )
        ensure(
          rows.some((row) => row.managed === managed && row.service === c.service && row.existing),
          'Only independent logins can be imported.',
        )
        const user = await existingLogin(tx, c.service, r.ref)
        const id = await storeProfile(
          tx,
          {
            action: 'credential',
            id: null,
            kind: 'password',
            name: r.name.slice(0, 60) + ' · ' + c.service + ' · ' + randomUUID().slice(0, 8),
            username: user.username,
            secret: user.password,
            enable: '',
          },
          managed,
        )
        await tx.$executeRaw`INSERT INTO collection.preference(managed,service,credential) VALUES(${managed},${c.service},${id})`
      }
      return ids.length
    }
    case 'preference':
      if (c.credential)
        await tx.$executeRaw`INSERT INTO collection.preference(managed,service,credential) VALUES(${c.managed},${c.service},${c.credential}) ON CONFLICT(managed,service) DO UPDATE SET credential=excluded.credential`
      else
        await tx.$executeRaw`DELETE FROM collection.preference WHERE managed=${c.managed} AND service=${c.service}`
      break
    case 'zone':
      await tx.$executeRaw`INSERT INTO collection.zone(id,name) VALUES(${randomUUID()},${c.name})`
      break
    case 'move': {
      ensure(zoneIds.has(c.zone), stale)
      ensure(
        !s.sources.some(
          (r) =>
            r.managed === c.managed &&
            r.configured &&
            !s.bindings.some(
              (b) =>
                b.ref === r.ref &&
                b.managed === c.managed &&
                (b.service === 'legacy') === (r.kind === 'LEGACY'),
            ),
        ),
        'Adopt independently configured targets before moving zones.',
      )
      const [occupied] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM inventory.managed WHERE zone=${c.zone} AND ip=${c.ip}::inet AND id<>${c.managed}`
      ensure(!occupied, 'Address already in use in this zone.')
      await tx.$executeRaw`UPDATE inventory.managed SET zone=${c.zone},ip=${c.ip}::inet,updated=now() WHERE id=${c.managed}`
      break
    }
    case 'worker':
      ensure(!c.id || s.workers.some((w) => w.id === c.id), stale)
      ensure(
        c.zones.every((z) => zoneIds.has(z)),
        stale,
      )
      ensure(
        c.id !== 'local' || (c.zones.length === 1 && c.zones[0] === 'default'),
        'The existing collectors only serve Default.',
      )
      await tx.$executeRaw`INSERT INTO collection.worker(id,name,enabled,zones) VALUES(${c.id ?? randomUUID()},${c.name},${c.enabled},${c.zones}::text[]) ON CONFLICT(id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,zones=excluded.zones`
      break
    case 'fleet': {
      ensure(!c.id || s.fleets.some((g) => g.id === c.id), stale)
      const rules = c.criteria
      ensure(
        rules
          ? Object.keys(rules).length > 0 && !c.members.length
          : c.members.length > 0 && c.members.every((id) => deviceIds.has(id)),
        'Select members or at least one dynamic rule.',
      )
      ensure(!rules?.site || s.sites.some((t) => t.id === rules.site), stale)
      ensure(!rules?.zone || zoneIds.has(rules.zone), stale)
      await tx.$executeRaw`INSERT INTO collection.fleet(id,name,members,criteria) VALUES(${c.id ?? randomUUID()},${c.name},${c.members}::text[],${rules ? JSON.stringify(rules) : null}::jsonb)
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,members=excluded.members,criteria=excluded.criteria`
      break
    }
    case 'policy':
      await savePolicy(tx, s, c)
      break
    case 'auto':
      ensure(
        s.policies.some((p) => p.id === c.id && p.enabled && p.fleet),
        'Only enabled group policies can auto-enroll.',
      )
      await tx.$executeRaw`UPDATE collection.policy SET automatic=${c.enabled} WHERE id=${c.id}`
      break
    case 'maintenance':
      ensure(
        (c.managed || c.fleet) &&
          Date.parse(c.starts) < Date.parse(c.ends) &&
          Date.parse(c.ends) > Date.now(),
        'Choose a target and a valid future end time.',
      )
      await tx.$executeRaw`INSERT INTO collection.maintenance(id,managed,fleet,services,starts,ends) VALUES(${randomUUID()},${c.managed},${c.fleet},${c.services}::text[],${c.starts}::timestamptz,${c.ends}::timestamptz)`
      break
    case 'remove':
      if (c.entity === 'maintenance')
        await tx.$executeRaw`DELETE FROM collection.maintenance WHERE id=${c.id}`
      if (c.entity === 'policy') {
        await tx.$executeRaw`UPDATE backups.schedule SET enabled=false,manual=NULL WHERE id=(SELECT schedule FROM collection.policy WHERE id=${c.id})`
        await tx.$executeRaw`DELETE FROM collection.policy WHERE id=${c.id}`
      }
      if (c.entity === 'credential')
        await tx.$executeRaw`DELETE FROM collection.credential WHERE id=${c.id}`
      if (c.entity === 'worker')
        await tx.$executeRaw`DELETE FROM collection.worker WHERE id=${c.id} AND id<>'local'`
      if (c.entity === 'fleet') await tx.$executeRaw`DELETE FROM collection.fleet WHERE id=${c.id}`
      break
    case 'release': {
      const row = rows.find((r) => r.managed === c.managed && r.service === c.service)
      ensure(row?.paused, 'Pause collection first.')
      ensure(
        !s.policies.some((p) => p.id === row.policy && p.automatic),
        'Turn off automatic enrollment for this policy first.',
      )
      if (
        c.service !== 'legacy' &&
        !s.bindings.some(
          (b) => b.ref === row.source && b.service !== 'legacy' && b.service !== c.service,
        )
      ) {
        const [membership] = await tx.$queryRaw<
          { device: string }[]
        >`SELECT device FROM backups.membership WHERE device=${row.source} LIMIT 1`
        ensure(
          !membership || !row.active,
          'Disable the original backup schedules before releasing this target.',
        )
      }
      await tx.$executeRaw`DELETE FROM collection.enrollment WHERE managed=${c.managed} AND service=${c.service}`
      break
    }
    case 'pause': {
      const updated =
        await tx.$executeRaw`UPDATE collection.enrollment SET paused=${c.paused} WHERE managed=${c.managed} AND service=${c.service}`
      ensure(updated, stale)
      if (c.service === 'legacy')
        await tx.$executeRaw`UPDATE legacy_collection_device SET enabled=${!c.paused} WHERE "deviceId"=(SELECT ref FROM collection.enrollment WHERE managed=${c.managed} AND service='legacy')`
      break
    }
    case 'enroll': {
      const ids = new Set(c.ids)
      const selected = rows.filter((r) => r.service === c.service && ids.has(r.managed))
      ensure(selected.length === c.ids.length && selected.every((r) => r.ready), stale)
      await enroll(tx, s, selected)
      return selected.length
    }
  }
  return 1
}
const request = z.object({
  token: z.string().length(64),
  reason: z.string().trim().min(1).max(500),
  ticket: z.string().trim().max(128).default(''),
  change: command,
})
async function lock(tx: Tx, actor: Actor, reason: string, ticket = '') {
  // Match Legacy ingest lock order before touching the registry.
  await tx.$queryRaw`SELECT id FROM legacy_collection_settings WHERE id=1 FOR UPDATE`
  await lockInventory(tx, actor, 'collection', reason, ticket)
}
const options = { timeout: 60000, maxWait: 10000 }
export async function manageCollection(actor: Actor, input: unknown) {
  ensure(actor.role === 'admin', 'Administrator access required.')
  const { token, reason, ticket, change } = request.parse(input)
  return prisma.$transaction(async (tx) => {
    await lock(tx, actor, reason, ticket)
    const s = await state(tx),
      plan = preview(s)
    ensure(token === plan.token, stale)
    return apply(tx, s, change, plan.rows)
  }, options)
}
export async function autoEnroll() {
  const [found] = await prisma.$queryRaw<
    { id: string }[]
  >`SELECT id FROM collection.policy WHERE automatic AND enabled LIMIT 1`
  if (!found) return 0
  return prisma.$transaction(async (tx) => {
    await lock(
      tx,
      { id: 'system', userName: 'Inventory', role: 'admin' },
      'Automatic group enrollment',
    )
    const s = await state(tx)
    const rows = resolve(s)
      .filter((r) => r.ready && r.state === 'Automatic')
      .slice(0, 100)
    await enroll(tx, s, rows)
    return rows.length
  }, options)
}
