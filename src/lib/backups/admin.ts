import { dispatch, logins } from '@/lib/inventory/collection/bridge'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import {
  categories,
  check,
  id,
  label,
  open,
  platform,
  seal,
  target,
  type DevicePlan,
  type Profile,
  type Schedule,
  type Target,
} from './storage'
import commands from './commands.json'
import { expire } from './lifecycle'

const device = target.omit({ serial: true }).extend({
  id: id.optional(),
  username: label.optional(),
  password: z.string().min(1).max(1024).optional(),
  groups: z.array(label).min(1).max(100),
})
const schedule = z.object({
  id: id.optional(),
  group_name: label,
  profile: id,
  enabled: z.boolean(),
  minute: z.int().min(0).max(1439),
  zone: label.refine((zone) => {
    try {
      if (!/^(UTC|[A-Za-z_]+(?:\/[a-zA-Z_0-9+-]+)+)$/.test(zone)) return false
      new Intl.DateTimeFormat('en', { timeZone: zone })
      return true
    } catch {
      return false
    }
  }),
  hours: z.int().refine((h) => [1, 2, 3, 4, 6, 8, 12, 24].includes(h)),
  timeout: z.int().min(1).max(600),
  concurrency: z.int().min(1).max(50),
  retries: z.int().min(0).max(3),
})
export async function manage(action: string, input: unknown) {
  if (action === 'delete') {
    const { capture } = z.object({ capture: id }).parse(input)
    return { removed: await expire(capture) }
  }
  if (action === 'manual') {
    const { schedule } = z.object({ schedule: id }).parse(input)
    check(!schedule.startsWith('inventory-'), 'Manage Inventory schedules in Inventory', 409)
    const queued = await prisma.$executeRaw`UPDATE backups.schedule s SET manual=${randomUUID()}
 WHERE s.id=${schedule} AND manual IS NULL AND EXISTS(
 SELECT FROM backups.membership m JOIN backups.device d ON d.id=m.device JOIN backups.profile p ON p.platform=d.platform
 WHERE m.group_name=s.group_name AND p.id=s.profile AND NOT EXISTS(SELECT FROM collection.enrollment e WHERE e.service<>'legacy' AND e.ref=d.id))`
    check(queued, 'No matching devices or already queued', 409)
  } else if (action === 'device') {
    const d = device.parse(input)
    check(!d.id?.startsWith('archive-'), 'Historical identities cannot run scheduled collections')
    const key = d.id ?? randomUUID()
    check(!d.stack || !d.asset)
    check(Boolean(d.username) === Boolean(d.password), 'Provide both username and password')
    const encrypted = d.username
      ? await seal(
          Buffer.from(JSON.stringify({ username: d.username, password: d.password })),
          'credentials:' + key,
        )
      : null
    await prisma.$transaction(async (tx) => {
      const asset = d.asset ? await tx.device.findUnique({ where: { id: d.asset } }) : null
      check(
        !d.asset || (asset && !asset.deviceStackId),
        'Choose a standalone device or a whole stack',
      )
      if (d.stack)
        check(
          await tx.device.count({ where: { deviceStackId: d.stack } }),
          'Choose a populated stack',
        )
      const [existing] = await tx.$queryRaw<
        DevicePlan[]
      >`SELECT credentials,platform,host(ip) AS ip FROM backups.device WHERE id=${key} FOR UPDATE`
      const [bound] = await tx.$queryRaw<
        { ref: string }[]
      >`SELECT ref FROM collection.enrollment WHERE service<>'legacy' AND ref=${key}`
      check(!bound, 'Manage this target in Inventory', 409)
      check(!existing || existing.platform === d.platform, 'Platform cannot change')
      check(encrypted || existing?.ip === d.ip, 'Enter credentials for this address')
      await tx.$executeRaw`INSERT INTO backups.device(id,name,site,ip,platform,credentials,asset,stack,serial)
 VALUES(${key},${d.name},${d.site},${d.ip}::inet,${d.platform},${encrypted ?? existing.credentials},${d.asset},${d.stack},${asset?.serialNumber ?? null})
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,site=excluded.site,ip=excluded.ip,asset=excluded.asset,stack=excluded.stack,serial=excluded.serial,credentials=excluded.credentials`
      await tx.$executeRaw`DELETE FROM backups.membership WHERE device=${key}`
      await tx.$executeRaw`INSERT INTO backups.membership SELECT DISTINCT unnest(${d.groups}::text[]),${key}`
    })
    return { id: key }
  } else if (action === 'profile') {
    const p = z
      .object({
        name: label,
        platform,
        commands: z.array(label).min(1).max(200),
        exclusions: z.array(label).max(30),
      })
      .parse(input)
    check(
      p.platform === 'apic'
        ? p.commands.join(',') === 'snapshot'
        : p.commands.every((c) => commands.includes(c)),
      'Unapproved command',
    )
    await prisma.$executeRaw`INSERT INTO backups.profile SELECT ${randomUUID()},${p.name},coalesce(max(version),0)+1,${p.platform},${p.commands}::text[],${p.exclusions}::text[] FROM backups.profile WHERE name=${p.name}`
  } else if (action === 'schedule') {
    const s = schedule.parse(input)
    check(!s.id?.startsWith('inventory-'), 'Reserved Inventory schedule', 409)
    check(!s.profile.startsWith('archive-'), 'Historical profiles cannot be scheduled')
    if (s.enabled) {
      const matches =
        await prisma.$queryRaw`SELECT 1 FROM backups.membership m JOIN backups.device d ON d.id=m.device JOIN backups.profile p ON p.platform=d.platform
      WHERE m.group_name=${s.group_name} AND p.id=${s.profile} AND NOT EXISTS(SELECT FROM collection.enrollment e WHERE e.service<>'legacy' AND e.ref=d.id) LIMIT 1`
      check(
        Array.isArray(matches) && matches.length,
        'No devices in this group match the selected platform',
      )
    }
    await prisma.$executeRaw`INSERT INTO backups.schedule(id,group_name,profile,enabled,zone,minute,hours,concurrency,timeout,retries)
 VALUES(${s.id ?? randomUUID()},${s.group_name},${s.profile},${s.enabled},${s.zone},${s.minute},${s.hours},${s.concurrency},${s.timeout},${s.retries})
 ON CONFLICT(id) DO UPDATE SET group_name=excluded.group_name,profile=excluded.profile,enabled=excluded.enabled,zone=excluded.zone,minute=excluded.minute,hours=excluded.hours,concurrency=excluded.concurrency,timeout=excluded.timeout,retries=excluded.retries,updated=now()`
  } else if (action === 'retention') {
    const { category, days } = z
      .object({ category: z.enum(categories), days: z.int().positive().max(36500).nullable() })
      .parse(input)
    await prisma.$executeRaw`UPDATE backups.retention SET days=${days} WHERE category=${category}`
  } else check(false, 'Unknown operation', 404)
  return { ok: true }
}

export async function administration() {
  const [devices, profiles, schedules, retention, audit, worker, storage, owners, issues] =
    await Promise.all([
      prisma.$queryRaw<
        (Target & { groups: string[] })[]
      >`SELECT d.id,d.name,d.site,host(d.ip) ip,d.platform,d.asset,d.stack,d.serial,array_agg(m.group_name ORDER BY m.group_name) groups FROM backups.device d JOIN backups.membership m ON m.device=d.id WHERE NOT EXISTS(SELECT FROM collection.enrollment e WHERE e.service<>'legacy' AND e.ref=d.id) GROUP BY d.id ORDER BY d.name`,
      prisma.$queryRaw<
        Profile[]
      >`SELECT * FROM backups.profile WHERE platform<>'archive' ORDER BY name,version DESC`,
      prisma.$queryRaw<
        Schedule[]
      >`SELECT * FROM backups.schedule WHERE id NOT LIKE 'inventory-%' ORDER BY group_name,id`,
      prisma.$queryRaw<
        { category: string; days: number | null }[]
      >`SELECT * FROM backups.retention ORDER BY category`,
      prisma.$queryRaw<
        { at: string; actor: string; action: string; target: string; outcome: number }[]
      >`SELECT at,actor,action,target,outcome FROM backups.audit ORDER BY id DESC LIMIT 50`,
      prisma.$queryRaw<
        {
          seen: string
          health: { pending: number; free: number; oldest: string | null; blocked: number }
        }[]
      >`SELECT seen,health FROM backups.worker`,
      prisma.$queryRaw<
        { bytes: number; items: number }[]
      >`SELECT coalesce(sum(octet_length(payload)),0)::float8 bytes,count(*)::int items FROM backups.content`,
      prisma.$queryRaw<
        { id: string; name: string; kind: string }[]
      >`SELECT id,name || ' / ' || coalesce("serialNumber",'Unverified') name,'asset' AS kind FROM device WHERE device_stack_id IS NULL UNION ALL SELECT id,name,'stack' FROM device_stack s WHERE EXISTS(SELECT FROM device WHERE device_stack_id=s.id) ORDER BY name`,
      prisma.$queryRaw<
        { name: string; sync: string }[]
      >`SELECT name,sync FROM backups.capture WHERE sync IN ('conflict','unlinked','pending','unverified') AND removed IS NULL ORDER BY collected DESC LIMIT 20`,
    ])
  return {
    devices,
    profiles,
    schedules,
    retention,
    audit,
    worker: worker[0] ?? null,
    storage: storage[0],
    owners,
    issues,
    commands,
  }
}

export async function plan() {
  return prisma.$transaction(
    async (tx) => {
      const { excluded, grants } = await dispatch(tx, false)
      const schedules = await tx.$queryRaw<
        (Schedule & { commands: string[]; platform: string })[]
      >`SELECT s.*,p.commands,p.platform FROM backups.schedule s JOIN backups.profile p ON p.id=s.profile WHERE s.enabled OR s.manual IS NOT NULL`
      const approved = [...grants.values()].flat()
      const credentials = await logins(
        tx,
        approved.map((t) => t.credential),
      )
      const active = approved.length
        ? await tx.$queryRaw<
            Target[]
          >`SELECT id,name,site,host(ip) ip,platform,asset,stack,serial FROM backups.device WHERE NOT archive AND id=ANY(${[...new Set(approved.map((t) => t.ref))]}::text[]) ORDER BY id`
        : []
      const targets = new Map(active.map((t) => [t.id, t]))
      return Promise.all(
        schedules.map(async (s) => {
          if (s.id.startsWith('inventory-')) {
            const devices = (grants.get(s.id) ?? []).flatMap((g) => {
              const target = targets.get(g.ref)
              return target?.platform === s.platform
                ? [{ ...target, credentials: credentials.get(g.credential)! }]
                : []
            })
            return { ...s, devices }
          }
          const devices = await tx.$queryRaw<
            DevicePlan[]
          >`SELECT d.id,d.name,d.site,host(d.ip) ip,d.platform,d.credentials,d.asset,d.stack,d.serial FROM backups.device d JOIN backups.membership m ON m.device=d.id WHERE m.group_name=${s.group_name} AND d.platform=${s.platform} AND NOT d.archive AND NOT(d.id=ANY(${excluded}::text[])) ORDER BY d.id`
          return {
            ...s,
            devices: await Promise.all(
              devices.map(async (d) => ({
                ...d,
                credentials: JSON.parse(
                  (await open(d.credentials, 'credentials:' + d.id)).toString(),
                ),
              })),
            ),
          }
        }),
      )
    },
    { isolationLevel: 'RepeatableRead', timeout: 30000 },
  )
}
