import { digest } from '../foundation/registry'
import { services, type Device, type Fleet, type State } from './model'

const norm = (s: string) => s.normalize('NFC').trim().toLowerCase()
const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]))
const key = (id: string, service: string) => JSON.stringify([id, service])
function index<T>(items: T[], fn: (item: T) => string) {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const k = fn(item)
    if (!map.has(k)) map.set(k, [])
    map.get(k)!.push(item)
  }
  return map
}

export function matches(d: Device, g: Fleet, classification?: string) {
  const c = g.criteria
  return c
    ? (!c.site || d.site === c.site) &&
        (!c.classification || classification === c.classification) &&
        (!c.zone || d.zone === c.zone) &&
        (!c.status || d.status === c.status) &&
        (!c.platform || norm(d.platform ?? '') === norm(c.platform)) &&
        (!c.kind || d.kinds.includes(c.kind))
    : g.members.includes(d.id)
}

export function resolve(s: State, now = Date.now()) {
  const sites = byId(s.sites),
    profiles = byId(s.profiles),
    credentials = byId(s.credentials)
  const bindings = new Map(s.bindings.map((b) => [key(b.managed, b.service), b]))
  const prefs = new Map(s.preferences.map((p) => [key(p.managed, p.service), p.credential]))
  const linked = index(s.sources, (r) => key(r.managed ?? '', r.kind))
  const byIp = index(s.sources, (r) => key(r.ip ?? '', r.kind))
  const byName = index(s.sources, (r) => key(norm(r.name), norm(r.site)))
  // The Legacy collector uses site + hostname as its unique identity.
  const legacyIdentities = index(
    s.devices.filter((d) => d.zone === 'default' && d.site),
    (d) => key(norm(d.name), d.site!),
  )
  const activeWindows = s.windows.filter(
    (w) => Date.parse(w.starts) <= now && now < Date.parse(w.ends),
  )
  const local = s.workers.find((w) => w.id === 'local' && w.enabled)
  const staticMembers = new Map(
    s.fleets.filter((g) => !g.criteria).map((g) => [g.id, new Set(g.members)]),
  )
  const policies = index(s.policies, (p) => p.managed ?? '')
  return s.devices.flatMap((d) => {
    const site = sites.get(d.site ?? '')
    const groups = s.fleets
      .filter((g) => staticMembers.get(g.id)?.has(d.id) ?? matches(d, g, site?.classification))
      .map((g) => g.id)
    const candidates = [
      ...(policies.get(d.id) ?? []),
      ...(policies.get('') ?? []).filter((p) => !p.fleet || groups.includes(p.fleet)),
    ]
    const workers = s.workers.filter((w) => w.enabled && w.zones.includes(d.zone))
    return services.map((service) => {
      const legacy = service === 'legacy',
        kind = legacy ? 'LEGACY' : 'BACKUP'
      const rank = (p: State['policies'][number]) =>
        p.managed ? 10002 : p.fleet ? p.priority + 1 : 0
      const sorted = candidates
        .filter((p) => p.service === service)
        .sort((a, b) => rank(b) - rank(a))
      const policy = sorted[0],
        tie = sorted.length > 1 && rank(policy) === rank(sorted[1])
      const override = prefs.get(key(d.id, service)),
        fallback = prefs.get(key(d.id, 'default'))
      const deviceLogin = override ?? (policy?.managed ? policy.credential : null) ?? fallback
      const groupPolicies = sorted.filter((p) => p.fleet)
      const group = groupPolicies[0]
      const ambiguousLogin =
        !deviceLogin &&
        group?.enabled &&
        group.credential &&
        groupPolicies[1]?.priority === group.priority
      const credential = credentials.get(
        deviceLogin ?? (group?.enabled && !ambiguousLogin ? group.credential : null) ?? '',
      )
      const profile = profiles.get(policy?.profile ?? '')
      const alternate = legacy
        ? null
        : candidates
            .filter((p) => p.service === (service === 'backup' ? 'diagnostics' : 'backup'))
            .sort((a, b) => rank(b) - rank(a))[0]
      const binding = bindings.get(key(d.id, service))
      const refs = linked.get(key(d.id, kind)) ?? []
      const source = refs.length === 1 ? refs[0] : null
      const other = (byIp.get(key(d.ip ?? '', kind)) ?? []).some((r) => r.ref !== source?.ref)
      const collision =
        legacy &&
        site &&
        (byName.get(key(norm(d.name), norm(site.name))) ?? []).some(
          (r) => r.kind === 'LEGACY' && r.ref !== source?.ref,
        )
      const maintenance = activeWindows.some(
        (w) =>
          w.services.includes(service) &&
          (w.managed === d.id || (!!w.fleet && groups.includes(w.fleet))),
      )
      const maintenanceMode = d.status === 'MAINTENANCE' && !policy?.during_maintenance
      const suspended = maintenance || maintenanceMode
      function blocker() {
        if (tie)
          return (
            'Equal priority · ' +
            sorted
              .filter((p) => rank(p) === rank(policy))
              .map((p) => p.name)
              .join(', ')
          )
        if (!policy?.enabled) return null
        if (!['ACTIVE', 'MAINTENANCE'].includes(d.status))
          return 'Device is ' + d.status.toLowerCase()
        if (!d.ip) return 'Missing management IP'
        if (!site) return 'Missing site'
        if (legacy && site.name.length > 100) return 'Site name is too long'
        if (
          legacy &&
          !source &&
          (legacyIdentities.get(key(norm(d.name), site.id))?.length ?? 0) > 1
        )
          return 'Duplicate Legacy hostname at this site'
        if (!workers.length) return 'No enabled worker in this zone'
        if (!local?.zones.includes(d.zone) || d.zone !== 'default')
          return 'Waiting for a zone-capable worker'
        if (ambiguousLogin) return 'Equal priority group credentials'
        if (!credential) return 'Choose credentials'
        if (credential.restricted && credential.restricted !== d.id)
          return 'Device-specific credential'
        if (credential.elevated || credential.kind !== 'password')
          return 'Current workers require SSH passwords without an enable secret'
        if (refs.length > 1) return 'Multiple linked targets'
        if (binding && binding.ref !== source?.ref) return 'Restore the collection link'
        if (!legacy) {
          if (!profile) return 'Choose a live backup profile'
          if (
            !source &&
            alternate?.enabled &&
            profile.platform !== profiles.get(alternate.profile ?? '')?.platform
          )
            return 'Backup and diagnostics platforms differ'
          if (source && source.platform !== profile.platform) return 'Backup platform mismatch'
        }
        if (source && source.ip !== d.ip && !binding) return 'Linked target address differs'
        if (other || collision) return 'Reconcile existing target first'
        return null
      }
      const issue = blocker()
      const signature = digest([
        d.id,
        d.ip,
        d.zone,
        d.name,
        d.asset,
        d.stack,
        d.serial,
        site?.name,
        service,
        policy?.id,
        policy?.driver,
        policy?.mode,
        policy?.profile,
        policy?.hours,
        policy?.minute,
        policy?.timezone,
        credential?.id,
        credential?.revision,
      ])
      const approved = !!binding && binding.signature === signature && source?.ip === d.ip
      const external =
        !binding &&
        source?.configured &&
        !(kind === 'BACKUP' && ['backup', 'diagnostics'].some((k) => bindings.has(key(d.id, k))))
      const canAutomate = !external && (!source || source.ip === d.ip)
      function status() {
        if (tie) return 'Conflict'
        if (!policy?.enabled) return external ? 'Existing' : 'Disabled'
        if (issue) return 'Blocked'
        if (binding?.paused) return 'Paused'
        if (suspended) return 'Maintenance'
        if (approved) return 'Enrolled'
        if (policy.automatic && canAutomate) return 'Automatic'
        return 'Review'
      }
      const state = status()
      return {
        managed: d.id,
        service,
        groups,
        policy: policy?.id ?? null,
        credential: credential?.id ?? null,
        workers: workers.map((w) => (w.id === 'local' ? w.name : w.name + ' (staged)')),
        via: override
          ? 'Service override'
          : policy?.managed && policy.credential
            ? 'Device policy'
            : fallback
              ? 'Device default'
              : credential
                ? 'Group policy'
                : null,
        state,
        canAutomate,
        issue,
        signature,
        source: source?.ref ?? null,
        active: !!source?.active,
        bound: !!binding,
        existing: !!external,
        paused: binding?.paused ?? false,
        approved,
        maintenance: suspended,
        ready: state === 'Review' || state === 'Automatic',
      }
    })
  })
}
export type Decision = ReturnType<typeof resolve>[number]
export function preview(s: State) {
  const rows = resolve(s)
  return { rows, token: digest([s, rows.map((r) => r.state)]) }
}
