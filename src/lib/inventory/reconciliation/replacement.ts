import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Tx } from '../foundation/registry'
import { serialKey } from '../sources/identity'
import { lockInventory } from '../sources/locking'
import { ensure } from './validation'

export const approval = z.object({
  action: z.literal('approve'),
  managed: z.string(),
  outgoing: z.string(),
  incoming: z.string(),
  starts: z.iso.datetime(),
  expires: z.iso.datetime(),
  disposition: z.enum(['FAULTY', 'RMA', 'RETIRED', 'SPARE']),
})
export async function approve(tx: Tx, input: z.infer<typeof approval>) {
  const id = randomUUID()
  const inserted = await tx.$queryRaw<{ expected: string }[]>`INSERT INTO inventory.replacement
 (id,managed,outgoing,incoming,member,expected,disposition,starts,expires)
 SELECT ${id},a.managed,a.asset,d.id,a.member,d."serialNumber",${input.disposition}::"DeviceStatus",${input.starts}::timestamptz,${input.expires}::timestamptz
 FROM inventory.assignment a JOIN device d ON d.id=${input.incoming} JOIN device old ON old.id=a.asset
 WHERE a.managed=${input.managed} AND a.asset=${input.outgoing} AND a.ended IS NULL
 AND d."serialNumber" IS NOT NULL AND d.status IN ('IN_STOCK','SPARE','STAGING')
 AND d.device_stack_id IS NULL AND d."rackId" IS NULL AND (old.kind=d.kind OR old.kind='Unclassified' OR d.kind='Unclassified')
 AND NOT EXISTS(SELECT FROM inventory.assignment WHERE asset=d.id AND ended IS NULL)
 AND NOT EXISTS(SELECT FROM inventory_source WHERE "deviceId"=d.id)
 AND NOT EXISTS(SELECT FROM device x WHERE x.id<>d.id AND lower(trim(x."serialNumber"))=lower(trim(d."serialNumber")))
 AND ${input.starts}::timestamptz<${input.expires}::timestamptz AND ${input.expires}::timestamptz>now()
 RETURNING expected`
  ensure(
    serialKey(inserted[0]?.expected),
    'Choose an available, unracked spare of the same kind with a unique serial and a valid window.',
  )
  return id
}

export async function complete(
  tx: Tx,
  id: string,
  observed: string,
  member: number,
  legacyId: string | null = null,
) {
  const [swap] = await tx.$queryRaw<
    {
      managed: string
      outgoing: string
      incoming: string
      member: number
      expected: string
      disposition: string
    }[]
  >`
 SELECT r.managed,r.outgoing,r.incoming,r.member,r.expected,r.disposition::text
 FROM inventory.replacement r JOIN inventory.assignment a ON a.managed=r.managed AND a.asset=r.outgoing AND a.member=r.member AND a.ended IS NULL
 JOIN device d ON d.id=r.incoming JOIN device old ON old.id=r.outgoing JOIN inventory.managed m ON m.id=r.managed
 WHERE r.id=${id} AND r.state='Approved' AND now()>=r.starts AND now()<r.expires
 AND r.member=${member} AND d."serialNumber"=r.expected AND d.status IN ('IN_STOCK','SPARE','STAGING')
 AND (old.kind=d.kind OR old.kind='Unclassified' OR d.kind='Unclassified')
 AND d.device_stack_id IS NULL AND d."rackId" IS NULL AND (old."rackId" IS NULL OR d."heightU"<=old."heightU")
 AND NOT EXISTS(SELECT FROM inventory.assignment WHERE asset=d.id AND ended IS NULL)
 AND NOT EXISTS(SELECT FROM inventory_source WHERE "deviceId"=d.id)
 AND NOT EXISTS(SELECT FROM device x WHERE x.id<>d.id AND lower(trim(x."serialNumber"))=lower(trim(d."serialNumber")))
 AND (NOT ${!!legacyId} OR (m.kind='Standalone' AND old.device_stack_id IS NULL AND EXISTS(
 SELECT FROM inventory_source s JOIN legacy_device l ON l.id=s."legacyDeviceId"
 WHERE s."deviceId"=r.outgoing AND l.id=${legacyId}::text AND l.active
 AND lower(trim(l."serialNumber"))=lower(trim(r.expected)) AND l."inventoryMetadataConflict" IS NULL)))
 FOR UPDATE OF r,d,old`
  if (!swap || !serialKey(observed) || serialKey(swap.expected) !== serialKey(observed)) {
    if (legacyId) return false
    ensure(false, 'Check the window, spare availability, rack height, member and observed serial.')
  }
  const { managed, outgoing, incoming, expected, disposition } = swap
  await tx.$executeRaw`UPDATE inventory.replacement SET completed=now(),state='Completed' WHERE id=${id}`
  await tx.$executeRaw`UPDATE inventory.assignment SET ended=now() WHERE asset=${outgoing} AND ended IS NULL`
  await tx.$executeRaw`WITH prior AS (SELECT * FROM device WHERE id=${outgoing}), released AS (
 UPDATE device SET "rackId"=NULL,location=NULL,management_ip=NULL,device_stack_id=NULL,stack_member=NULL,stack_role=NULL,
 status=${disposition}::"DeviceStatus","updatedAt"=now() WHERE id=${outgoing} RETURNING id)
 UPDATE device d SET "rackId"=p."rackId","rackPosition"=p."rackPosition",site_id=p.site_id,location=p.location,management_ip=p.management_ip,
 device_stack_id=p.device_stack_id,stack_member=p.stack_member,stack_role=p.stack_role,status='ACTIVE',"updatedAt"=now()
 FROM prior p JOIN released x ON x.id=p.id WHERE d.id=${incoming}`
  await tx.$executeRaw`INSERT INTO inventory.assignment(managed,asset,member) VALUES(${managed},${incoming},${member})`
  await tx.$executeRaw`UPDATE inventory_source SET "deviceId"=${incoming},"serialAtLink"=${expected},"updatedAt"=now(),
 "conflictReason"=CASE WHEN ${!!legacyId} THEN NULL ELSE 'Awaiting replacement serial confirmation' END WHERE "deviceId"=${outgoing}`
  await tx.$executeRaw`UPDATE backups.device SET asset=${incoming},serial=${expected} WHERE asset=${outgoing} AND NOT archive`
  await tx.$executeRaw`UPDATE inventory.managed SET updated=now() WHERE id=${managed}`
  return true
}

// Only a fresh, ordered Legacy observation on the primary standalone source is authoritative.
export async function observeReplacement(tx: Tx, legacy: string, serial: string, collected: Date) {
  const [plan] = await tx.$queryRaw<{ id: string }[]>`SELECT r.id FROM inventory.replacement r
 JOIN inventory_source s ON s."deviceId"=r.outgoing AND s."legacyDeviceId"=${legacy}
 WHERE r.state='Approved' AND ${collected}>=r.starts AND ${collected}<r.expires AND ${collected}<=now()
 AND lower(trim(r.expected))=${serialKey(serial)}`
  if (!plan) {
    // A manual installation can happen after the source has already observed the new serial.
    // Identical polls do not enqueue another reconciliation job.
    const [pending] = await tx.$queryRaw<
      { id: string }[]
    >`SELECT s.id FROM inventory_source s JOIN inventory.replacement r ON r.incoming=s."deviceId"
 WHERE s."legacyDeviceId"=${legacy} AND s."conflictReason"='Awaiting replacement serial confirmation'
 AND r.completed<=${collected} AND lower(trim(s."serialAtLink"))=${serialKey(serial)} LIMIT 1`
    if (pending) {
      await lockInventory(tx)
      await tx.inventorySource.updateMany({
        where: {
          id: pending.id,
          legacyDeviceId: legacy,
          conflictReason: 'Awaiting replacement serial confirmation',
          serialAtLink: { equals: serial, mode: 'insensitive' },
        },
        data: { conflictReason: null },
      })
    }
    return
  }
  await lockInventory(
    tx,
    { id: legacy, userName: 'Legacy' },
    'replacement',
    'Observed approved serial',
  )
  await complete(tx, plan.id, serial, 1, legacy)
}
