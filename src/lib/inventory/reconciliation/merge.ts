import { digest, registry, type Tx } from '../foundation/registry'
import { serialKey } from '../sources/identity'
import { ensure, stale } from './validation'

export type Pair = { entity: 'device' | 'managed'; old: string; keep: string }
export async function previewMerge(tx: Tx, pair: Pair) {
  const { entity, old, keep } = pair
  ensure(old !== keep, 'Select two different records.')
  const data = await registry(tx)
  const physical = entity === 'device'
  const records = physical ? data.assets : data.managed
  const left = records.find((r) => r.id === old),
    right = records.find((r) => r.id === keep)
  ensure(left && right, stale)
  const [refs] = await tx.$queryRaw<
    {
      sources: number
      configs: number
      targets: number
      captures: number
      assignments: number
      pending: boolean
    }[]
  >`
 SELECT (SELECT count(*)::int FROM inventory_source WHERE ${physical} AND "deviceId"=ANY(${[old, keep]})) sources,
 (SELECT count(*)::int FROM inventory_config WHERE ${physical} AND "deviceId"=ANY(${[old, keep]})) configs,
 CASE WHEN ${physical} THEN (SELECT count(*)::int FROM backups.device WHERE asset=${old})
 ELSE (SELECT count(*)::int FROM inventory.relationship WHERE managed=${old}) END targets,
 (SELECT count(*)::int FROM inventory.capture_owner WHERE CASE WHEN ${physical} THEN asset ELSE managed END=${old}) captures,
 (SELECT count(*)::int FROM inventory.assignment WHERE CASE WHEN ${physical} THEN asset ELSE managed END=${old}) assignments,
 EXISTS(SELECT FROM inventory.replacement WHERE state='Approved' AND
 CASE WHEN ${physical} THEN outgoing=ANY(${[old, keep]}) OR incoming=ANY(${[old, keep]}) ELSE managed=ANY(${[old, keep]}) END) pending`
  const blockers: string[] = []
  if (!physical) {
    const [used] = await tx.$queryRaw<
      { used: boolean }[]
    >`SELECT EXISTS(SELECT FROM collection.enrollment WHERE managed=${old} UNION ALL SELECT FROM collection.policy WHERE managed=${old} UNION ALL SELECT FROM collection.preference WHERE managed=${old} UNION ALL SELECT FROM collection.fleet WHERE ${old}=ANY(members) UNION ALL SELECT FROM collection.maintenance WHERE managed=${old} AND ends>now()) used`
    if (used.used)
      blockers.push(
        'Keep the device with collection settings or remove those settings before merging.',
      )
  }
  if (refs.pending) blockers.push('Resolve pending replacements first.')
  if (left.site && right.site && left.site !== right.site)
    blockers.push('Resolve the different sites first.')
  if ('number' in left && 'number' in right) {
    if (
      serialKey(left.serial) &&
      serialKey(right.serial) &&
      serialKey(left.serial) !== serialKey(right.serial)
    )
      blockers.push('Different serial numbers require a replacement.')
    if (left.tag && right.tag && left.tag !== right.tag)
      blockers.push('Resolve the conflicting asset tags.')
    if (left.ip && right.ip && left.ip !== right.ip)
      blockers.push('Resolve different physical management addresses first.')
    if (left.stack || right.stack) blockers.push('Resolve original stack membership first.')
    if (left.managed && right.managed) blockers.push('Both records have active assignments.')
    if (left.rack) blockers.push('Keep the racked asset or unmount the duplicate first.')
    if (refs.sources > 1 || refs.configs > 1)
      blockers.push('Overlapping primary sources or configurations.')
  } else if ('members' in left && 'members' in right) {
    if (
      left.kind !== right.kind ||
      left.zone !== right.zone ||
      [left.status, right.status].includes('DECOMMISSIONED')
    )
      blockers.push('Choose matching device types and zones with active identities.')
    if (left.members.length && right.members.length)
      blockers.push('Resolve overlapping hardware assignments.')
    if (left.ip && right.ip && left.ip !== right.ip)
      blockers.push('Resolve conflicting management addresses.')
  }
  const fields = [
    'name',
    'kind',
    'status',
    'site',
    'ip',
    'serial',
    'tag',
    'model',
    'vendor',
    'platform',
    'location',
    'notes',
    'members',
  ]
  const values = (r: typeof left) =>
    fields.map((k) => {
      const v = Reflect.get(r, k)
      return Array.isArray(v)
        ? v.map((m) => data.assets.find((a) => a.id === m.asset)?.number).join(', ')
        : k === 'site'
          ? data.sites.find((s) => s.id === v)?.name
          : v
    })
  const a = values(left),
    b = values(right)
  const differences = fields.flatMap((field, i) =>
    a[i] !== b[i] ? [{ field, old: String(a[i] || '—'), keep: String(b[i] || '—') }] : [],
  )
  return { refs, blockers, differences, token: digest([pair, left, right, refs]) }
}

export async function merge(tx: Tx, pair: Pair, token: string) {
  const plan = await previewMerge(tx, pair)
  ensure(plan.token === token, stale)
  ensure(!plan.blockers.length, plan.blockers[0])
  const { entity, old, keep } = pair
  if (entity === 'device') {
    const duplicate = await tx.device.findUniqueOrThrow({ where: { id: old } })
    await tx.$executeRaw`UPDATE device SET status='RETIRED',"assetTag"=NULL,"serialNumber"=NULL,management_ip=NULL,"updatedAt"=now() WHERE id=${old}`
    await tx.$executeRaw`UPDATE device SET "serialNumber"=coalesce("serialNumber",${duplicate.serialNumber}),
  "assetTag"=coalesce("assetTag",${duplicate.assetTag}),management_ip=coalesce(management_ip,${duplicate.managementIp}),site_id=coalesce(site_id,${duplicate.siteId}),"updatedAt"=now() WHERE id=${keep}`
    await tx.$executeRaw`UPDATE inventory_source SET "deviceId"=${keep},"updatedAt"=now() WHERE "deviceId"=${old}`
    await tx.$executeRaw`UPDATE inventory_config SET "deviceId"=${keep} WHERE "deviceId"=${old}`
    await tx.$executeRaw`UPDATE backups.device SET asset=${keep} WHERE asset=${old}`
  } else {
    const [src] = await tx.$queryRaw<
      { ip: string | null; site_id: string | null }[]
    >`SELECT host(ip) ip,site_id FROM inventory.managed WHERE id=${old}`
    await tx.$executeRaw`UPDATE inventory.managed SET ip=NULL,status='DECOMMISSIONED',updated=now() WHERE id=${old}`
    await tx.$executeRaw`UPDATE inventory.managed SET ip=coalesce(ip,${src.ip}::inet),site_id=coalesce(site_id,${src.site_id}),updated=now() WHERE id=${keep}`
    await tx.$executeRaw`UPDATE inventory.relationship SET managed=${keep} WHERE managed=${old}`
  }
  await tx.$executeRaw`WITH closed AS (UPDATE inventory.assignment SET ended=now() WHERE ended IS NULL
 AND CASE WHEN ${entity}='device' THEN asset ELSE managed END=${old} RETURNING *)
 INSERT INTO inventory.assignment(managed,asset,member)
 SELECT CASE WHEN ${entity}='managed' THEN ${keep} ELSE managed END,CASE WHEN ${entity}='device' THEN ${keep} ELSE asset END,member FROM closed`
  await tx.$executeRaw`UPDATE inventory.redirect SET survivor=${keep} WHERE entity=${entity} AND survivor=${old}`
  await tx.$executeRaw`INSERT INTO inventory.redirect(entity,old_id,survivor) VALUES(${entity},${old},${keep})`
}
