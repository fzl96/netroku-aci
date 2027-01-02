import { randomUUID } from 'node:crypto'
import { encrypt, decrypt } from '@/lib/crypto'
import { open, seal } from '@/lib/backups/storage'
import { normalizeLegacyKey } from '@/lib/legacy-ingest/common'
import type { Tx } from '../foundation/registry'
import { ensure, stale } from '../reconciliation/validation'
import type { State } from './model'
import { resolve, type Decision } from './resolve'
import { state } from './query'

export type Login = { username: string; password: string }
// Resolve only profiles authorized for this worker plan, once per distinct login.
export async function logins(tx: Tx, ids: string[]) {
  const result = new Map<string, Login>()
  const unique = [...new Set(ids)]
  if (!unique.length) return result
  const rows = await tx.$queryRaw<
    { credential: string; ciphertext: string }[]
  >`SELECT credential,ciphertext FROM collection.secret WHERE credential=ANY(${unique}::text[])`
  ensure(rows.length === unique.length, 'Credential unavailable.')
  for (const row of rows) {
    const data = JSON.parse(decrypt(row.ciphertext))
    ensure(
      data.id === row.credential && data.username && data.secret && !data.enable,
      'Credential unavailable.',
    )
    result.set(row.credential, { username: data.username, password: data.secret })
  }
  return result
}

export async function existingLogin(
  tx: Tx,
  service: 'legacy' | 'backup',
  ref: string,
): Promise<Login> {
  if (service === 'legacy') {
    const c = await tx.legacyCollectionDevice.findUniqueOrThrow({ where: { deviceId: ref } })
    return { username: decrypt(c.encUsername), password: decrypt(c.encPassword) }
  }
  const [row] = await tx.$queryRaw<
    { credentials: Uint8Array }[]
  >`SELECT credentials FROM backups.device WHERE id=${ref} AND NOT archive`
  return JSON.parse((await open(row.credentials, 'credentials:' + ref)).toString())
}

export async function enroll(tx: Tx, s: State, rows: Decision[]) {
  const devices = new Map(s.devices.map((d) => [d.id, d]))
  const sites = new Map(s.sites.map((t) => [t.id, t.name]))
  const policies = new Map(s.policies.map((p) => [p.id, p]))
  const passwords = await logins(
    tx,
    rows.map((r) => r.credential!),
  )
  const created = new Map<string, string>()
  for (const row of rows) {
    ensure(row.ready && row.policy && row.credential, stale)
    const d = devices.get(row.managed)!,
      p = policies.get(row.policy)!
    const site = sites.get(d.site!)!
    const kind = row.service === 'legacy' ? 'LEGACY' : 'BACKUP'
    const key = kind + d.id
    const ref = row.source || created.get(key) || randomUUID()
    const user = passwords.get(row.credential)!
    if (kind === 'LEGACY') {
      const driver = p.driver!,
        mode = p.mode!
      if (!row.source) {
        await tx.legacyDevice.create({
          data: {
            id: ref,
            site,
            siteKey: normalizeLegacyKey(site),
            hostname: d.name,
            hostnameKey: normalizeLegacyKey(d.name),
            managementIp: d.ip!,
            deviceType: driver,
          },
        })
      }
      if (row.source)
        await tx.legacyDevice.update({
          where: { id: ref },
          data: { managementIp: d.ip!, deviceType: driver },
        })
      const data = {
        managementIp: d.ip!,
        deviceType: driver,
        mode,
        enabled: true,
        encUsername: encrypt(user.username),
        encPassword: encrypt(user.password),
      }
      await tx.legacyCollectionDevice.upsert({
        where: { deviceId: ref },
        create: { deviceId: ref, ...data },
        update: data,
      })
    } else {
      const platform = s.profiles.find((profile) => profile.id === p.profile)!.platform
      if (!row.source && !created.has(key)) {
        const bytes = await seal(Buffer.from(JSON.stringify(user)), 'credentials:' + ref)
        await tx.$executeRaw`INSERT INTO backups.device(id,name,site,ip,platform,credentials,asset,stack,serial)
 VALUES(${ref},${d.name},${site},${d.ip}::inet,${platform},${bytes},${d.asset},${d.stack},${d.serial})`
      } else {
        const [target] = await tx.$queryRaw<
          { platform: string }[]
        >`SELECT platform FROM backups.device WHERE id=${ref} AND NOT archive FOR UPDATE`
        ensure(target?.platform === platform, 'Backup platform mismatch.')
        if (row.source && row.bound) {
          const bytes = await seal(Buffer.from(JSON.stringify(user)), 'credentials:' + ref)
          await tx.$executeRaw`UPDATE backups.device SET ip=${d.ip}::inet,credentials=${bytes},asset=${d.asset},stack=${d.stack},serial=${d.serial} WHERE id=${ref}`
        }
      }
    }
    if (!row.source && !created.has(key)) {
      await tx.$executeRaw`INSERT INTO inventory.relationship(kind,ref,managed,basis) VALUES(${kind},${ref},${d.id},'Collection enrollment')`
      created.set(key, ref)
    }
    await tx.$executeRaw`INSERT INTO collection.enrollment(managed,service,ref,signature)
 VALUES(${d.id},${row.service},${ref},${row.signature})
 ON CONFLICT(managed,service) DO UPDATE SET ref=excluded.ref,signature=excluded.signature,paused=false`
  }
}

// The old collectors remain the sole executors. Evaluate approvals again when work
// is requested, including window boundaries and changes to dynamic membership.
export async function dispatch(tx: Tx, legacy: boolean) {
  const [needed] = await tx.$queryRaw<
    { yes: boolean }[]
  >`SELECT EXISTS(SELECT FROM collection.enrollment WHERE (service='legacy')=${legacy}) OR EXISTS(SELECT FROM collection.maintenance WHERE starts<=now() AND ends>now()) AS yes`
  const excluded = new Set<string>()
  const grants = new Map<string, { ref: string; credential: string }[]>()
  if (needed.yes) {
    const s = await state(tx)
    const policies = new Map(s.policies.map((p) => [p.id, p]))
    for (const b of s.bindings) if ((b.service === 'legacy') === legacy) excluded.add(b.ref)
    for (const r of resolve(s)) {
      if ((r.service === 'legacy') !== legacy || !r.source) continue
      if (r.maintenance && r.existing && r.service !== 'diagnostics') excluded.add(r.source)
      if (r.state !== 'Enrolled') continue
      if (legacy) excluded.delete(r.source)
      else {
        const schedule = policies.get(r.policy!)!.schedule!
        if (!grants.has(schedule)) grants.set(schedule, [])
        grants.get(schedule)!.push({ ref: r.source, credential: r.credential! })
      }
    }
  }
  return { excluded: [...excluded], grants }
}
