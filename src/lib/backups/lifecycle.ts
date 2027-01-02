import { prisma } from '@/lib/prisma'
import { serialKey } from '@/lib/inventory/sources/identity'
import { lockInventory } from '@/lib/inventory/sources/locking'
import { check, unpack, type Stored } from './storage'

export async function expire(capture: string | null = null) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(721460903)`
      if (capture) {
        const updated =
          await tx.$executeRaw`UPDATE backups.capture SET removed=now(), framing=null,sync=null WHERE id=${capture} AND removed IS NULL`
        check(updated, 'Capture unavailable', 404)
      }
      const expired = await tx.$queryRaw<{ hash: string }[]>`WITH due AS (
 SELECT capture,collected,ordinal,hash FROM backups.result
 WHERE removed IS NULL AND (CASE WHEN ${capture}::text IS NULL THEN expires<=now() ELSE capture=${capture} END)
 LIMIT 2000)
 UPDATE backups.result r SET removed=now(),hash=null,normalized=null FROM due d
 WHERE (r.capture,r.collected,r.ordinal)=(d.capture,d.collected,d.ordinal) RETURNING d.hash`
      if (expired.length) {
        const hashes = expired.map((e) => e.hash)
        await tx.$executeRaw`DELETE FROM backups.document d WHERE hash=ANY(${hashes}::text[]) AND NOT EXISTS(SELECT FROM backups.result r WHERE r.hash=d.hash AND normalized IS NOT NULL)`
        await tx.$executeRaw`DELETE FROM backups.content c WHERE hash=ANY(${hashes}::text[]) AND NOT EXISTS(SELECT FROM backups.result r WHERE r.hash=c.hash)`
      }
      return expired.length
    },
    { timeout: 30000 },
  )
}

type SyncRow = Stored & {
  id: string
  serial: string | null
  asset: string | null
  stack: string | null
  owner: string | null
  linked: string | null
  collected: Date
  platform: 'nxos' | 'iosxe'
}
export async function syncPending() {
  return prisma.$transaction(async (tx) => {
    await lockInventory(tx)
    const rows = await tx.$queryRaw<
      SyncRow[]
    >`SELECT DISTINCT ON (c.id) c.id,c.serial,c.owner,c.platform,c.collected,d.asset,d.stack,d.serial AS linked,b.hash,b.payload
 FROM backups.capture c JOIN backups.device d ON d.id=c.device
 JOIN backups.result r ON r.capture=c.id AND r.collected=c.collected
 JOIN backups.content b ON b.hash=r.hash WHERE c.sync='pending' AND NOT d.archive AND c.archive_path IS NULL AND r.command='show run' AND r.status='success'
 ORDER BY c.id,r.ordinal DESC LIMIT 20`
    for (const row of rows) {
      const { id, asset, stack, serial, linked, collected, platform } = row
      let outcome = 'unlinked'
      if (row.owner && (asset || stack)) {
        const owner = asset ? { deviceId: asset } : { deviceStackId: stack! }
        const device = asset ? await tx.device.findUnique({ where: { id: asset } }) : null
        const valid = asset
          ? device &&
            !device.deviceStackId &&
            linked !== null &&
            linked === device.serialNumber &&
            serialKey(serial) !== null &&
            serialKey(serial) === serialKey(linked)
          : await tx.device.count({ where: { deviceStackId: stack } })
        outcome = asset && !serialKey(serial) ? 'unverified' : 'conflict'
        if (valid && row.owner === (asset ?? stack)) {
          const existing = await tx.inventoryConfig.findUnique({ where: owner })
          const rawConfig = (await unpack(row)).toString()
          if (!existing || existing.collectedAt < collected) {
            const data = { platform, rawConfig, collectedAt: collected }
            await tx.inventoryConfig.upsert({
              where: owner,
              create: { ...owner, ...data },
              update: data,
            })
            outcome = 'synced'
          } else if (existing.collectedAt > collected) outcome = 'older'
          else if (existing.rawConfig === rawConfig && existing.platform === platform)
            outcome = 'synced'
        }
      }
      await tx.$executeRaw`UPDATE backups.capture SET sync=${outcome} WHERE id=${id} AND removed IS NULL`
    }
    return rows.length
  })
}
