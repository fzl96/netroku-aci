import type { Tx } from '../foundation/registry'
import type { State } from './model'

// Explicit projection. No worker credentials, encrypted columns or raw configurations.
export async function state(tx: Tx): Promise<State> {
  const devices = await tx.$queryRaw<
    State['devices']
  >`SELECT m.id,m.name,host(m.ip) ip,m.zone,m.status,m.platform,
 CASE WHEN count(a.asset)=0 THEN m.site_id ELSE min(d.site_id) END site,
 coalesce(array_agg(DISTINCT d.kind ORDER BY d.kind) FILTER(WHERE d.kind IS NOT NULL),'{}') kinds,
 CASE WHEN m.kind='Standalone' AND min(d.device_stack_id) IS NULL THEN min(a.asset) END asset,
 CASE WHEN m.kind='Stack' AND count(d.device_stack_id)=count(a.asset) AND count(DISTINCT d.device_stack_id)=1 THEN min(d.device_stack_id) END stack,
 CASE WHEN m.kind='Standalone' THEN min(d."serialNumber") END serial
 FROM inventory.managed m LEFT JOIN inventory.assignment a ON a.managed=m.id AND a.ended IS NULL
 LEFT JOIN device d ON d.id=a.asset WHERE m.status<>'DECOMMISSIONED' AND NOT EXISTS(SELECT FROM inventory.redirect WHERE entity='managed' AND old_id=m.id) GROUP BY m.id ORDER BY m.name,m.id`
  const sites = await tx.$queryRaw<
    State['sites']
  >`SELECT id,name,classification FROM site ORDER BY name,id`
  const zones = await tx.$queryRaw<
    State['zones']
  >`SELECT id,name FROM collection.zone ORDER BY name`
  const workers = await tx.$queryRaw<
    State['workers']
  >`SELECT id,name,zones,enabled FROM collection.worker ORDER BY name`
  const credentials = await tx.$queryRaw<
    State['credentials']
  >`SELECT id,name,kind,elevated,restricted,revision FROM collection.credential ORDER BY name`
  const fleets = await tx.$queryRaw<
    State['fleets']
  >`SELECT id,name,members,criteria FROM collection.fleet ORDER BY name`
  const preferences = await tx.$queryRaw<
    State['preferences']
  >`SELECT managed,service,credential FROM collection.preference ORDER BY managed,service`
  const profiles = await tx.$queryRaw<
    State['profiles']
  >`SELECT id,name||' v'||version AS name,platform FROM backups.profile WHERE id NOT LIKE 'archive-%' AND platform<>'archive' ORDER BY name,id`
  const policies = await tx.$queryRaw<
    State['policies']
  >`SELECT p.id,p.name,p.service,p.managed,p.fleet,p.priority,p.enabled,p.automatic,p.credential,p.driver,p.mode,p.schedule,p.during_maintenance,s.profile,coalesce(s.hours,24) hours,coalesce(s.minute,0) AS "minute",coalesce(s.zone,'Asia/Jakarta') timezone FROM collection.policy p LEFT JOIN backups.schedule s ON s.id=p.schedule ORDER BY p.name`
  const windows = await tx.$queryRaw<
    State['windows']
  >`SELECT id,managed,fleet,services,starts::text,ends::text FROM collection.maintenance WHERE ends>now() ORDER BY starts,id`
  const bindings = await tx.$queryRaw<
    State['bindings']
  >`SELECT managed,service,ref,signature,paused FROM collection.enrollment ORDER BY managed,service`
  const sources = await tx.$queryRaw<State['sources']>`
 SELECT 'LEGACY' kind,l.id ref,r.managed,l.hostname name,coalesce(c."managementIp",l."managementIp") ip,l.site,c."deviceId" IS NOT NULL configured,coalesce(c."deviceType",l."deviceType") platform,coalesce(c.enabled,false) active
 FROM legacy_device l LEFT JOIN legacy_collection_device c ON c."deviceId"=l.id LEFT JOIN inventory.relationship r ON r.kind='LEGACY' AND r.ref=l.id
 UNION ALL SELECT 'BACKUP',b.id,r.managed,b.name,host(b.ip),b.site,true,b.platform,
 EXISTS(SELECT FROM backups.membership bm JOIN backups.schedule s ON s.group_name=bm.group_name JOIN backups.profile p ON p.id=s.profile WHERE bm.device=b.id AND (s.enabled OR s.manual IS NOT NULL) AND b.platform=p.platform)
 FROM backups.device b LEFT JOIN inventory.relationship r ON r.kind='BACKUP' AND r.ref=b.id WHERE NOT b.archive ORDER BY kind,ref`
  const { intervalMinutes: interval, enabled: scheduled } =
    await tx.legacyCollectionSettings.findUniqueOrThrow({
      where: { id: 1 },
      select: { intervalMinutes: true, enabled: true },
    })
  return {
    devices,
    sites,
    zones,
    workers,
    credentials,
    fleets,
    preferences,
    profiles,
    policies,
    windows,
    bindings,
    sources,
    interval,
    scheduled,
  }
}
