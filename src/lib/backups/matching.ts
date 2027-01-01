import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { z } from 'zod'
import { lockInventory } from '@/lib/inventory/sources/locking'
import { prisma } from '@/lib/prisma'
import { check, fingerprint, id, type Tx } from './storage'

type Address = { name: string; ip: string | null }
type Archive = Address & {
  id: string
  site: string
  review: boolean
  asset: string | null
  stack: string | null
}
type Owner = {
  key: string
  name: string
  asset: string | null
  stack: string | null
  serial: string | null
  addresses: (Address & { serial?: string })[]
}
const hostname = (name: string) => name.trim().toLowerCase()
function address(value: string | null) {
  const ip = value?.trim()
  return ip && isIP(ip) ? ipaddr.parse(ip).toString() : null
}

// Only populated stacks and standalone devices are valid Inventory owners.
async function inventory(tx: Tx) {
  const devices = await tx.device.findMany({
    select: {
      id: true,
      name: true,
      serialNumber: true,
      managementIp: true,
      deviceStack: {
        select: { id: true, name: true, observedHostname: true, observedManagementIp: true },
      },
    },
    orderBy: { id: 'asc' },
  })
  const owners = new Map<string, Owner>()
  const names = new Map<string, Set<string>>()
  const ips = new Map<string, Set<string>>()
  function index(map: Map<string, Set<string>>, value: string | null, key: string) {
    if (!value) return
    if (!map.has(value)) map.set(value, new Set())
    map.get(value)!.add(key)
  }
  for (const device of devices) {
    const stack = device.deviceStack
    const key = stack ? 'stack:' + stack.id : 'asset:' + device.id
    let owner = owners.get(key)
    if (!owner) {
      owner = {
        key,
        name: stack?.name ?? device.name,
        asset: stack ? null : device.id,
        stack: stack?.id ?? null,
        serial: stack ? null : device.serialNumber,
        addresses: [],
      }
      owners.set(key, owner)
      if (stack) {
        const ip = address(stack.observedManagementIp)
        owner.addresses.push({ name: stack.name, ip })
        if (stack.observedHostname) owner.addresses.push({ name: stack.observedHostname, ip })
      }
    }
    owner.addresses.push({
      name: device.name,
      ip: address(device.managementIp),
      serial: device.serialNumber ?? undefined,
    })
  }
  for (const owner of owners.values()) {
    for (const row of owner.addresses) {
      index(names, hostname(row.name), owner.key)
      index(ips, row.ip, owner.key)
    }
  }
  return { owners, names, ips }
}

function match(row: Archive, index: Awaited<ReturnType<typeof inventory>>) {
  const { id, name, site, ip, asset, stack } = row
  const current = asset ? 'asset:' + asset : stack ? 'stack:' + stack : null
  const byName = index.names.get(hostname(name))
  const byIp = ip ? index.ips.get(address(ip) ?? '') : undefined
  const candidates = [...new Set([...(byName ?? []), ...(byIp ?? [])])]
  const base = { id, name, site, ip, current, candidates }
  if (current) return { ...base, status: 'linked' as const, reason: 'Already linked' }
  if (!candidates.length)
    return { ...base, status: 'unmatched' as const, reason: 'No matching hostname or IP' }
  const review = (reason: string) => ({ ...base, status: 'review' as const, reason })
  if (candidates.length > 1) return review('Multiple Inventory owners')
  if (!byIp) return review('Hostname only')
  if (!byName) return review('IP only')
  // Matching two different members of a stack is weaker than matching one member.
  const owner = index.owners.get(candidates[0])!
  if (!owner.addresses.some((a) => hostname(a.name) === hostname(name) && a.ip === address(ip)))
    return review('Different stack records')
  if (row.review) return review('Overlapping archive identities')
  return { ...base, status: 'ready' as const, reason: 'Hostname and IP' }
}

async function scan(tx: Tx, created?: string[]) {
  const archives = await tx.$queryRaw<Archive[]>`
    SELECT id, name, site, host(ip) AS ip, review, asset, stack
    FROM backups.device WHERE archive AND (${!created} OR id = ANY(${created ?? []}::text[]))
    ORDER BY site, name, id`
  const index = await inventory(tx)
  const rows = archives.map((row) => match(row, index))
  const ready = rows
    .filter((row) => row.status === 'ready')
    .map((row) => ({ id: row.id, owner: index.owners.get(row.candidates[0])! }))
  return { rows, ready, owners: index.owners }
}

type Scan = Awaited<ReturnType<typeof scan>>
const token = (result: Scan) => fingerprint(JSON.stringify(result.ready))

export async function inventoryMatches() {
  const result = await scan(prisma)
  return { rows: result.rows, owners: [...result.owners.values()], token: token(result) }
}

async function writeLinks(tx: Tx, changes: { id: string; owner: Owner | null }[]) {
  if (!changes.length) return 0
  const data = changes.map(({ id, owner }) => ({
    id,
    asset: owner?.asset ?? null,
    stack: owner?.stack ?? null,
    serial: owner?.serial ?? null,
  }))
  const count = await tx.$executeRaw`
    UPDATE backups.device d SET asset=v.asset, stack=v.stack, serial=v.serial
    FROM jsonb_to_recordset(${JSON.stringify(data)}::jsonb) AS v(id text,asset text,stack text,serial text)
    WHERE d.archive AND d.id=v.id`
  check(count === changes.length, 'Archive changed. Scan again.', 409)
  return count
}

// Only new identities participate. A later capture must preserve an admin's correction or unlink.
export async function linkNewArchives(tx: Tx, created: string[]) {
  if (!created.length) return
  await lockInventory(tx)
  const result = await scan(tx, created)
  await writeLinks(tx, result.ready)
}

const ownerKey = z.string().min(1).max(256)
const change = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('bulk'), token: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({
    action: z.literal('set'),
    id,
    previous: ownerKey.nullable(),
    owner: ownerKey.nullable(),
  }),
])
export async function updateMatches(input: unknown) {
  const request = change.parse(input)
  return prisma.$transaction(
    async (tx) => {
      // Serialize with imports and Inventory edits before rechecking the preview.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(721460903)`
      await lockInventory(tx)
      if (request.action === 'bulk') {
        const result = await scan(tx)
        check(token(result) === request.token, 'Matches changed. Scan again before linking.', 409)
        return { updated: await writeLinks(tx, result.ready) }
      }
      const { rows, owners } = await scan(tx, [request.id])
      const row = rows[0]
      check(row, 'Imported device not found', 404)
      check(row.current === request.previous, 'Link changed. Scan again before editing.', 409)
      const owner = request.owner === null ? null : owners.get(request.owner)
      check(owner !== undefined, 'Inventory owner unavailable. Scan again.', 409)
      return { updated: await writeLinks(tx, [{ id: row.id, owner }]) }
    },
    { maxWait: 10000, timeout: 30000 },
  )
}
