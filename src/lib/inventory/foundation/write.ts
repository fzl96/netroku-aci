import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { lockInventory } from '../sources/locking'
import { serialKey } from '../sources/identity'
import { canPlaceDevice } from '../rack-placement'
import { readiness, registry, type Tx } from './registry'
import { type asset, type managed, type record, type registration, command } from './validation'

export class RegistryError extends Error {}
function ensure(ok: unknown, message: string): asserts ok {
  if (!ok) throw new RegistryError(message)
}
const stale = 'This record changed. Refresh before saving.'
async function saveAsset(tx: Tx, a: z.infer<typeof asset>, id: string) {
  const [old] = await tx.$queryRaw<
    {
      name: string
      serial: string | null
      model: string
      updated: string
      kind: string
      source: boolean
    }[]
  >`
 SELECT name,"serialNumber" serial,model,"updatedAt"::text updated,kind,
 EXISTS(SELECT FROM inventory_source WHERE "deviceId"=d.id) AS source FROM device d WHERE id=${id} FOR UPDATE`
  if (a.id) ensure(old && old.updated === a.updated, stale)
  ensure(a.kind !== 'Unclassified' || old?.kind === 'Unclassified', 'Choose the equipment type.')
  const name = a.name || [a.vendor, a.model || a.kind].join(' ')
  ensure(
    !old?.source || (name === old.name && a.serial === old.serial && (a.model ?? '') === old.model),
    'Discovery manages this name, model and serial.',
  )
  ensure(
    !serialKey(old?.serial) || serialKey(old?.serial) === serialKey(a.serial),
    'Register replacement hardware as a separate asset.',
  )
  ensure(!a.serial || serialKey(a.serial), 'Leave unknown serial numbers blank.')
  if (a.serial || a.tag) {
    const [duplicate] = (await tx.$queryRaw`SELECT id FROM device WHERE id<>${id}
 AND (lower(trim("serialNumber"))=lower(${a.serial}::text) OR lower(trim("assetTag"))=lower(${a.tag}::text)) LIMIT 1`) as {
      id: string
    }[]
    ensure(!duplicate, 'Serial number or asset tag already in use.')
  }
  ensure(!a.position || a.rack, 'Choose a rack before setting a U position.')
  if (a.rack) {
    const rack = await tx.rack.findUnique({
      where: { id: a.rack },
      select: { heightU: true, siteId: true },
    })
    ensure(rack && rack.siteId === a.site, 'Choose a rack at the selected site.')
    if (a.position) {
      const peers = await tx.device.findMany({
        where: { rackId: a.rack },
        select: { id: true, rackPosition: true, heightU: true },
      })
      ensure(
        canPlaceDevice(peers, id, a.position, a.height, rack.heightU),
        'Placement exceeds the rack or overlaps existing equipment.',
      )
    }
  }
  const values = {
    name,
    serialNumber: a.serial,
    location: a.location,
    notes: a.notes || null,
    kind: a.kind,
    assetTag: a.tag,
    vendor: a.vendor,
    model: a.model ?? '',
    status: a.status,
    heightU: a.height,
    siteId: a.site,
    rackId: a.rack,
    rackPosition: a.position ?? null,
  }
  if (old) await tx.device.update({ where: { id }, data: values })
  else await tx.device.create({ data: { id, ...values } })
}

async function saveManaged(tx: Tx, m: z.infer<typeof managed>, id: string) {
  if (m.id) {
    const [active] = await tx.$queryRaw<
      { services: boolean; reserved: boolean }[]
    >`SELECT EXISTS(SELECT FROM inventory.relationship WHERE managed=${id}) services, EXISTS(SELECT FROM inventory.replacement WHERE managed=${id} AND state='Approved') reserved`
    ensure(!active.reserved, 'Resolve approved replacements before changing this device.')
    if (active.services) {
      const [removed] = await tx.$queryRaw<
        { asset: string }[]
      >`SELECT asset FROM inventory.assignment WHERE managed=${id} AND ended IS NULL AND NOT(asset=ANY(${m.members.map((row) => row.asset)}::text[])) LIMIT 1`
      ensure(
        !removed,
        'Use a reviewed replacement or unlink collection sources before removing hardware.',
      )
    }
    ensure(
      !active.services || m.status !== 'DECOMMISSIONED',
      'Unlink live sources before decommissioning.',
    )
  }
  const ending = m.status === 'DECOMMISSIONED'
  const members = ending ? [] : m.members
  ensure(
    m.kind === 'Stack' || members.every((r) => r.member === 1),
    'Standalone devices have one hardware slot.',
  )
  ensure(
    new Set(members.map((r) => r.asset)).size === members.length &&
      new Set(members.map((r) => r.member)).size === members.length,
    'Each asset and member number must be unique.',
  )
  const ids = members.map((r) => r.asset)
  if (ids.length) {
    const [assigned] = await tx.$queryRaw<
      { asset: string }[]
    >`SELECT asset FROM inventory.assignment
      WHERE asset=ANY(${ids}::text[]) AND managed<>${id} AND ended IS NULL LIMIT 1`
    ensure(!assigned, 'Hardware already assigned. Refresh and choose an available asset.')
  }
  const assets = await tx.device.findMany({
    where: { id: { in: ids } },
    select: { siteId: true, deviceStackId: true },
  })
  ensure(assets.length === ids.length, 'An asset no longer exists.')
  ensure(
    new Set(assets.map((a) => a.siteId).filter(Boolean)).size <= 1,
    'All members must share one site.',
  )
  const stacks = new Set(assets.map((a) => a.deviceStackId).filter(Boolean))
  if (stacks.size) {
    const [stack] = stacks
    ensure(
      m.kind === 'Stack' &&
        stacks.size === 1 &&
        assets.every((a) => a.deviceStackId === stack) &&
        (await tx.device.count({ where: { deviceStackId: stack } })) === members.length,
      'Keep the existing stack together. Review its members before assigning hardware.',
    )
  }
  const [current] = m.id
    ? await tx.$queryRaw<
        { zone: string; changed: boolean; bound: boolean }[]
      >`SELECT zone,ip IS DISTINCT FROM ${m.ip}::inet AS changed, EXISTS(SELECT FROM collection.enrollment WHERE managed=${id}) AS bound FROM inventory.managed WHERE id=${id}`
    : []
  ensure(!current || !m.zone || current.zone === m.zone, 'Use Collection to preview a zone move.')
  ensure(
    !current?.bound || (!current.changed && !ending),
    'Use Collection to move addresses or release enrollment before decommissioning.',
  )
  const zone = current?.zone ?? m.zone ?? 'default'
  const [taken] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM inventory.managed WHERE zone=${zone} AND ip=${m.ip}::inet AND id<>${id}`
  ensure(!taken || ending, 'Management IP already in use in this network zone.')
  const site = members.length ? null : m.site
  if (m.id) {
    const updated =
      await tx.$executeRaw`UPDATE inventory.managed SET name=${m.name},kind=${m.kind},ip=${ending ? null : m.ip}::inet,site_id=${site},platform=${m.platform},status=${m.status},updated=now()
 WHERE id=${id} AND updated::text=${m.updated ?? ''} AND status<>'DECOMMISSIONED'`
    ensure(updated, stale)
  } else {
    ensure(!ending, 'Create a device before decommissioning it.')
    await tx.$executeRaw`INSERT INTO inventory.managed(id,name,kind,zone,ip,site_id,platform,status)
 VALUES(${id},${m.name},${m.kind},${zone},${m.ip}::inet,${site},${m.platform},${m.status})`
  }
  const list = JSON.stringify(members)
  await tx.$executeRaw`UPDATE inventory.assignment a SET ended=now() WHERE managed=${id} AND ended IS NULL
 AND NOT EXISTS (SELECT FROM jsonb_to_recordset(${list}::jsonb) v(asset text,member int) WHERE v.asset=a.asset AND v.member=a.member)`
  await tx.$executeRaw`INSERT INTO inventory.assignment(managed,asset,member)
 SELECT ${id},v.asset,v.member FROM jsonb_to_recordset(${list}::jsonb) v(asset text,member int)
 WHERE NOT EXISTS (SELECT FROM inventory.assignment WHERE managed=${id} AND asset=v.asset AND ended IS NULL)`
}

async function save(tx: Tx, row: z.infer<typeof record>) {
  if (row.entity === 'type') {
    await tx.$executeRaw`INSERT INTO inventory.site_type(name) VALUES(${row.name})`
    return
  }
  const id = row.id ?? randomUUID()
  if (row.entity === 'assets') return saveAsset(tx, row, id)
  if (row.entity === 'managed') return saveManaged(tx, row, id)
  if (row.entity === 'sites') {
    const s = row
    const duplicates = await tx.site.count({
      where: { id: { not: id }, name: { equals: s.name, mode: 'insensitive' } },
    })
    ensure(!duplicates, 'A site with this name already exists.')
    if (s.id) {
      const updated =
        await tx.$executeRaw`UPDATE site SET name=${s.name},classification=${s.classification},code=${s.code},city=${s.city},region=${s.region},address=${s.address ?? null},latitude=${s.latitude ?? null},longitude=${s.longitude ?? null},"updatedAt"=now()
 WHERE id=${id} AND "updatedAt"::text=${s.updated ?? ''}`
      ensure(updated, stale)
    } else
      await tx.$executeRaw`INSERT INTO site(id,name,classification,code,city,region,address,latitude,longitude,"updatedAt")
 VALUES(${id},${s.name},${s.classification},${s.code},${s.city},${s.region},${s.address ?? null},${s.latitude ?? null},${s.longitude ?? null},now())`
    return
  }
  const m = row
  const names = [m.model, ...m.aliases].map((s) => s.toLowerCase())
  const [overlap] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM inventory.catalog WHERE id<>${id} AND lower(vendor)=lower(${m.vendor})
 AND EXISTS(SELECT FROM unnest(aliases||ARRAY[model]) a WHERE lower(a)=ANY(${names}::text[]))`
  ensure(
    !overlap && names.length === new Set(names).size,
    'Model or alias already used by this vendor.',
  )
  if (m.id) {
    const updated =
      await tx.$executeRaw`UPDATE inventory.catalog SET vendor=${m.vendor},model=${m.model},kind=${m.kind},aliases=${m.aliases}::text[],height=${m.height},family=${m.family},stackable=${m.stackable},updated=now()
 WHERE id=${id} AND updated::text=${m.updated ?? ''}`
    ensure(updated, stale)
    return
  }
  await tx.$executeRaw`INSERT INTO inventory.catalog(id,vendor,model,kind,aliases,height,family,stackable)
 VALUES(${id},${m.vendor},${m.model},${m.kind},${m.aliases}::text[],${m.height},${m.family},${m.stackable})`
}

async function register(tx: Tx, input: z.infer<typeof registration>) {
  const id = randomUUID()
  if (input.mode === 'spare') {
    await saveAsset(tx, { ...input.hardware, entity: 'assets', status: 'SPARE' }, id)
    return { href: '/inventory/assets/' + id, count: 1 }
  }
  const members: z.infer<typeof managed>['members'] = []
  const slots =
    input.mode === 'stack'
      ? input.members
      : input.mode === 'operational'
        ? [{ member: 1, hardware: input.hardware }]
        : []
  let created = 0
  for (const { member, hardware } of slots) {
    if (typeof hardware === 'string') {
      members.push({ member, asset: hardware })
      continue
    }
    const assetId = randomUUID()
    const label = input.mode === 'stack' ? input.device.name + ' #' + member : input.device.name
    try {
      await saveAsset(tx, { ...hardware, entity: 'assets', name: hardware.name || label }, assetId)
    } catch (error) {
      if (input.mode === 'stack' && error instanceof RegistryError)
        throw new RegistryError('Member ' + member + ' · ' + error.message)
      throw error
    }
    created++
    members.push({ member, asset: assetId })
  }
  await saveManaged(
    tx,
    {
      ...input.device,
      entity: 'managed',
      members,
      kind:
        input.mode === 'unidentified'
          ? input.device.kind
          : input.mode === 'stack'
            ? 'Stack'
            : 'Standalone',
      site: input.mode === 'unidentified' ? input.device.site : null,
    },
    id,
  )
  return { href: '/inventory/managed/' + id, count: created + 1 }
}

async function apply(tx: Tx, c: z.infer<typeof command>['change']) {
  if (c.entity === 'register') return register(tx, c.input)
  if (c.entity === 'adopt') {
    const plan = await readiness(tx, await registry(tx))
    ensure(plan.token === c.token, 'Inventory changed. Review a new preview.')
    const ready = plan.proposals.filter((p) => !p.reason).map((p) => ({ ...p, id: randomUUID() }))
    ensure(ready.length, 'No ready devices.')
    await tx.$executeRaw`WITH targets AS (
 SELECT * FROM jsonb_to_recordset(${JSON.stringify(ready)}::jsonb) v(id text,name text,kind text,ip text,members jsonb)
 ), created AS (
 INSERT INTO inventory.managed(id,name,kind,ip,status) SELECT id,name,kind,ip::inet,'ACTIVE' FROM targets RETURNING id
 )
 INSERT INTO inventory.assignment(managed,asset,member) SELECT t.id,v.asset,v.member
 FROM targets t JOIN created USING(id) CROSS JOIN LATERAL jsonb_to_recordset(t.members) v(asset text, member int)`
    return ready.length
  }
  if (c.entity === 'move') {
    const moved =
      await tx.$executeRaw`UPDATE device SET site_id=${c.site},location=${c.location},"rackId"=NULL,"rackPosition"=NULL,
 status=coalesce(${c.status ?? null}::"DeviceStatus",status),"updatedAt"=now() WHERE id=ANY(${c.ids}::text[])`
    ensure(moved === c.ids.length, stale)
    return moved
  }
  if (c.entity === 'import') {
    for (const [i, row] of c.rows.entries()) {
      ensure(!('id' in row && row.id), 'CSV registration only creates records.')
      try {
        await save(tx, row)
      } catch (e) {
        if (e instanceof RegistryError)
          throw new RegistryError('Row ' + (i + 2) + ' · ' + e.message)
        throw e
      }
    }
    return c.rows.length
  }
  await save(tx, c)
  return 1
}

export async function writeRegistry(
  actor: { id: string; role: string; userName: string },
  input: unknown,
) {
  ensure(actor.role === 'admin', 'Administrator access required.')
  const { change, reason, ticket } = command.parse(input)
  return prisma.$transaction(
    async (tx) => {
      await lockInventory(tx, actor, change.entity, reason, ticket)
      return apply(tx, change)
    },
    { maxWait: 10000, timeout: 60000 },
  )
}
