import type { Tx } from '../foundation/registry'
import type { ComplianceTarget } from './report'

type Mapped = {
  id: string
  name: string
  kind: 'device' | 'stack'
  members: { id: string; name: string; stack: string | null }[]
  aci: boolean
  unverified: boolean
  boundary: Date | null
  hash: string | null
  platform: string | null
  collected: Date | null
}
export async function managedTargets(tx: Tx, legacy: ComplianceTarget[]) {
  const mapped = await tx.$queryRaw<Mapped[]>`WITH owners AS (
 SELECT m.id,m.name,CASE WHEN m.kind='Stack' THEN 'stack' ELSE 'device' END kind,
 coalesce(jsonb_agg(jsonb_build_object('id',d.id,'name',d.name,'stack',d.device_stack_id) ORDER BY a.member)
 FILTER(WHERE d.id IS NOT NULL),'[]') members,
 greatest((SELECT max(completed) FROM inventory.replacement WHERE managed=m.id OR managed IN (SELECT old_id FROM inventory.redirect WHERE entity='managed' AND survivor=m.id)),
 max(a.started) FILTER(WHERE EXISTS(SELECT FROM inventory.assignment h WHERE h.asset=a.asset AND h.ended IS NOT NULL AND h.managed<>m.id AND NOT EXISTS(SELECT FROM inventory.redirect WHERE entity='managed' AND old_id=h.managed AND survivor=m.id)))) boundary,
 EXISTS(SELECT FROM inventory.relationship r WHERE r.managed=m.id AND r.kind='ACI') aci,
 EXISTS(SELECT FROM inventory.relationship r LEFT JOIN inventory.evidence e USING(kind,ref)
 WHERE r.managed=m.id AND (e.ref IS NULL OR e.conflict IS NOT NULL OR (e.asset IS NOT NULL AND NOT EXISTS(
 SELECT FROM inventory.assignment aa WHERE aa.managed=m.id AND aa.asset=e.asset AND aa.ended IS NULL))
 OR (m.kind='Standalone' AND nullif(trim(e.serial),'') IS NOT NULL AND
 NOT EXISTS(SELECT FROM inventory.assignment aa JOIN device dd ON aa.asset=dd.id WHERE aa.managed=m.id AND aa.ended IS NULL
 AND lower(trim(dd."serialNumber"))=lower(trim(e.serial)))))) unverified
 FROM inventory.managed m LEFT JOIN inventory.assignment a ON a.managed=m.id AND a.ended IS NULL
 LEFT JOIN device d ON d.id=a.asset WHERE m.status IN ('ACTIVE','MAINTENANCE','SUSPENDED') GROUP BY m.id)
 SELECT m.*,b.hash,b.platform,b.collected FROM owners m LEFT JOIN LATERAL (
 SELECT r.hash,c.platform,c.collected FROM inventory.relationship l JOIN backups.device t ON l.ref=t.id AND NOT t.archive
 JOIN backups.capture c ON c.device=t.id AND c.removed IS NULL AND c.archive_path IS NULL
 JOIN inventory.assignment a ON a.managed=l.managed AND a.ended IS NULL
 JOIN device d ON d.id=a.asset AND lower(trim(d."serialNumber"))=lower(trim(c.serial))
 JOIN backups.result r ON r.capture=c.id AND r.collected=c.collected AND r.command='show run' AND r.status='success' AND r.removed IS NULL
 WHERE l.managed=m.id AND l.kind='BACKUP' AND m.kind='device' AND c.platform IN ('iosxe','nxos')
 AND NOT EXISTS(SELECT FROM inventory.capture_owner o LEFT JOIN inventory.redirect redirect ON redirect.entity='managed' AND redirect.old_id=o.managed
 WHERE o.capture=c.id AND coalesce(redirect.survivor,o.managed)<>m.id)
 AND c.sync IS DISTINCT FROM 'conflict' AND c.sync IS DISTINCT FROM 'unverified' AND r.hash IS NOT NULL AND (t.asset IS NULL OR t.asset=d.id)
 AND (m.boundary IS NULL OR c.collected>=m.boundary) AND (c.collected>=a.started OR NOT EXISTS(
 SELECT FROM inventory.assignment prev WHERE prev.asset=d.id AND prev.ended IS NOT NULL))
 ORDER BY c.collected DESC,c.id DESC,r.ordinal DESC LIMIT 1
 ) b ON true`
  const byOwner = new Map(legacy.map((t) => [t.id, t]))
  const used = new Set<string>()
  const devices = mapped.map((m) => {
    const members = m.members.map(({ id, name }) => ({ id, name }))
    const ids = [...new Set(m.members.map((a) => a.stack || a.id))]
    ids.forEach((id) => used.add(id))
    const previous = ids.length === 1 ? byOwner.get(ids[0]) : undefined
    let config = previous?.kind === m.kind ? previous.config : null
    if (config && m.boundary && config.collectedAt < m.boundary) config = null
    if (m.hash && m.platform && m.collected && (!config || m.collected > config.collectedAt))
      config = { id: m.hash, platform: m.platform, collectedAt: m.collected, backup: true }
    return {
      id: m.id,
      name: m.name,
      kind: m.kind,
      managed: true,
      members,
      aciLinked: previous?.aciLinked || m.aci,
      config: m.unverified || previous?.unverified ? null : config,
    }
  })
  return [...devices, ...legacy.filter((t) => !used.has(t.id) && !t.hidden)]
}
