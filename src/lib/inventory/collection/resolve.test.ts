import { expect, test } from 'bun:test'
import { resolve } from './resolve'
import type { Policy, State } from './model'
const base: Policy = {
  id: 'default',
  name: 'Default',
  enabled: true,
  priority: 0,
  driver: 'cisco_ios',
  mode: 'all',
  profile: null,
  hours: 24,
  minute: 0,
  timezone: 'UTC',
  schedule: null,
  automatic: false,
  managed: null,
  fleet: null,
  service: 'legacy',
  credential: null,
  during_maintenance: false,
}
function fixture(): State {
  return {
    devices: [
      {
        id: 'r1',
        name: 'router',
        zone: 'default',
        ip: '192.0.2.3',
        site: 'dc',
        status: 'ACTIVE',
        platform: 'ios',
        kinds: ['Router'],
        asset: null,
        stack: null,
        serial: null,
      },
    ],
    sites: [{ id: 'dc', name: 'DC', classification: 'Data center' }],
    workers: [{ id: 'local', enabled: true, zones: ['default'], name: 'Local' }],
    zones: [{ id: 'default', name: 'Default' }],
    fleets: [
      {
        id: 'routers',
        name: 'Routers',
        criteria: { kind: 'Router', classification: 'Data center', platform: 'IOS' },
        members: [],
      },
    ],
    credentials: ['group', 'device', 'override'].map((id) => ({
      id,
      name: id,
      kind: 'password',
      elevated: false,
      restricted: null,
      revision: 1,
    })),
    policies: [base, { ...base, id: 'group', fleet: 'routers', credential: 'group' }],
    preferences: [],
    windows: [],
    bindings: [],
    sources: [],
    profiles: [],
    interval: 30,
    scheduled: false,
  }
}
test('policy and login precedence resolve independently and never guess credentials', () => {
  const s = fixture()
  const row = () => resolve(s)[0]
  expect(row().credential).toBe('group')
  s.policies.push({ ...base, id: 'custom', managed: 'r1' })
  expect(row().policy).toBe('custom')
  expect(row().credential).toBe('group')
  s.preferences.push({ managed: 'r1', service: 'default', credential: 'device' })
  expect(row().credential).toBe('device')
  s.preferences.push({ managed: 'r1', service: 'legacy', credential: 'override' })
  expect(row().credential).toBe('override')
  s.credentials[2].restricted = 'r2'
  expect(row().ready).toBe(false)
  s.preferences = []
  s.policies = [base]
  expect(row().issue).toBe('Choose credentials')
  s.policies = []
  expect(row().state).toBe('Disabled')
})
test('status exceptions are per service and never bypass maintenance window boundaries', () => {
  const s = fixture()
  s.devices[0].status = 'MAINTENANCE'
  expect(resolve(s)[0].state).toBe('Maintenance')
  s.policies[1].during_maintenance = true
  s.windows.push({
    id: 'window',
    managed: null,
    fleet: 'routers',
    services: ['legacy'],
    starts: new Date(100).toISOString(),
    ends: new Date(200).toISOString(),
  })
  expect(resolve(s, 99)[0].ready).toBe(true)
  expect(resolve(s, 100)[0].ready).toBe(false)
  expect(resolve(s, 200)[0].ready).toBe(true)
  s.credentials[0].elevated = true
  expect(resolve(s)[0].ready).toBe(false)
})
test('automatic groups cannot take over independent targets or follow unapproved IP changes', () => {
  const s = fixture()
  s.policies[1].automatic = true
  s.sources.push({
    kind: 'LEGACY',
    name: 'router',
    ref: 'source',
    managed: 'r1',
    site: 'DC',
    ip: s.devices[0].ip,
    configured: true,
    active: true,
    platform: 'cisco_ios',
  })
  const row = () => resolve(s)[0]
  expect(row().state).toBe('Review')
  s.bindings.push({
    managed: 'r1',
    service: 'legacy',
    signature: row().signature,
    ref: 'source',
    paused: false,
  })
  expect(row().state).toBe('Enrolled')
  s.sources[0].ip = '192.0.2.4'
  expect(row().state).toBe('Review')
  s.sources[0].ip = s.devices[0].ip
  s.devices[0].ip = '192.0.2.5'
  expect(row().state).toBe('Review')
  s.workers[0].enabled = false
  expect(row().state).toBe('Blocked')
})

test('a duplicate site and hostname cannot create two Legacy targets', () => {
  const s = fixture()
  s.devices.push({ ...s.devices[0], id: 'r2', name: 'ROUTER', ip: '192.0.2.4' })
  const legacy = resolve(s).filter((row) => row.service === 'legacy')
  expect(legacy.every((row) => row.issue === 'Duplicate Legacy hostname at this site')).toBe(true)
  s.devices[1].zone = 'remote'
  expect(resolve(s)[0].state).toBe('Review')
})
