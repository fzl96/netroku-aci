import { Prisma } from '@prisma/client'
import type { ObjectInput } from './objects'
import { where } from './object-filters'

const { sql, empty } = Prisma
const address = sql`coalesce(d.management_ip,st."observedManagementIp")`
const source = sql`coalesce(lower(s.kind::text),'unlinked')`
const pod = sql`coalesce(nullif(n."podId",''),substring(n.dn from '^topology/pod-([0-9]+)/'))`
const linkState = sql`CASE
  WHEN n.id IS NOT NULL AND NOT n.present THEN 'absent'
  WHEN s.id IS NULL THEN 'unlinked'
  WHEN s."conflictReason" IS NOT NULL THEN 'conflict'
  WHEN s.kind='ACI' AND (n.id IS NULL OR h."lastNodeSyncAt" IS NULL) THEN 'unknown'
  WHEN s.kind='LEGACY' AND l.id IS NULL THEN 'unknown'
  WHEN s."acceptedRevision"<coalesce(n."inventoryRevision",l."inventoryRevision") THEN 'pending'
  ELSE 'linked' END`

export function isLeafLookup(a: ObjectInput) {
  return a.apicId !== undefined && a.pod !== undefined && a.leaf !== undefined
}

// Report the reason even when no device can be safely attributed to a leaf.
export function leafResolution(a: ObjectInput) {
  return sql`(SELECT CASE WHEN n.id IS NULL THEN 'missing' ELSE ${linkState} END
    FROM apic_host h LEFT JOIN node_snapshot n ON n."apicHostId"=h.id
      AND n.dn=${'topology/pod-' + a.pod + '/node-' + a.leaf}
    LEFT JOIN inventory_source s ON s."nodeSnapshotId"=n.id
    LEFT JOIN legacy_device l ON l.id=s."legacyDeviceId" WHERE h.id=${String(a.apicId)})`
}

export function devices(a: ObjectInput, details: boolean) {
  const fields = {
    id: sql`d.id`,
    name: sql`d.name`,
    serialNumber: sql`d."serialNumber"`,
    assetTag: sql`d."assetTag"`,
    managementIp: address,
    vendor: sql`d.vendor`,
    model: sql`d.model`,
    version: sql`coalesce(d.version,st."observedVersion")`,
    status: sql`d.status`,
    site: sql`site.name`,
    rack: sql`r.name`,
    rackPosition: sql`d."rackPosition"`,
    stack: sql`st.name`,
    stackMember: sql`d.stack_member`,
    stackRole: sql`d.stack_role`,
    source,
    apicId: sql`h.id`,
    apic: sql`h.name`,
    pod,
    leaf: sql`n."nodeId"`,
  }
  const text = sql`concat_ws(chr(31),${Prisma.join(Object.values(fields))},st."observedHostname")`
  return sql`SELECT d.id,d.name,d."serialNumber",d."assetTag",${address} AS "managementIp",
    d.status,d.vendor,d.model,${fields.version} AS version,site.name AS site,r.name AS rack,d."rackPosition",
    st.name AS stack,d.stack_member AS "stackMember",d.stack_role AS "stackRole",${source} AS source,h.id AS "apicId",h.name apic,
    ${pod} AS pod,n."nodeId" AS leaf,${linkState} AS "linkState",d."updatedAt",s."lastSeenAt",s."lastAppliedAt"
    ${
      details
        ? sql`,d."heightU",r."heightU" AS "rackHeightU",st."observedHostname" AS "stackHostname",
      s."matchedOn",s."lastAppliedObservationAt",
      (SELECT count(*) FROM device m WHERE m.device_stack_id=st.id) AS "stackMemberCount"`
        : empty
    }
    FROM device d LEFT JOIN rack r ON r.id=d."rackId" LEFT JOIN site ON site.id=r."siteId"
    LEFT JOIN device_stack st ON st.id=d.device_stack_id
    LEFT JOIN inventory_source s ON s."deviceId"=d.id OR (s."deviceStackId"=st.id AND NOT EXISTS
      (SELECT 1 FROM inventory_source direct WHERE direct."deviceId"=d.id))
    LEFT JOIN node_snapshot n ON n.id=s."nodeSnapshotId"
    LEFT JOIN apic_host h ON h.id=n."apicHostId"
    LEFT JOIN legacy_device l ON l.id=s."legacyDeviceId"
    WHERE ${where(a, fields, text)}
    ${isLeafLookup(a) ? sql`AND n.dn=${'topology/pod-' + a.pod + '/node-' + a.leaf} AND (${linkState})='linked'` : empty}`
}
