import { expect, test, mock } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Context } from './forms'
import { Enrollment } from './enrollment'
import { Policies, Credentials, Groups } from './policies'
import type { State } from '@/lib/inventory/collection/model'
import { preview } from '@/lib/inventory/collection/resolve'

mock.module('@/lib/inventory/collection/actions', () => ({
  reviewMove: () => {
    throw Error('Unexpected request')
  },
}))
const { Zones, Maintenance } = await import('./operations')
const data: State = {
  devices: [
    {
      id: 'r1',
      name: 'Edge router',
      ip: '192.0.2.1',
      zone: 'default',
      site: 's1',
      status: 'ACTIVE',
      platform: 'iosxe',
      kinds: ['Router'],
      asset: null,
      stack: null,
      serial: null,
    },
  ],
  sites: [{ id: 's1', name: 'Head office', classification: 'Office' }],
  workers: [{ id: 'local', zones: ['default'], enabled: true, name: 'Local' }],
  zones: [{ id: 'default', name: 'Default' }],
  credentials: [
    {
      id: 'c1',
      name: 'Shared login',
      kind: 'password',
      restricted: null,
      revision: 1,
      elevated: false,
    },
  ],
  policies: [],
  fleets: [],
  preferences: [],
  windows: [],
  bindings: [],
  sources: [],
  profiles: [],
  interval: 30,
  scheduled: false,
}
test('collection administration renders each setup step, including disabled devices', () => {
  const plan = {
    ...preview(data),
    data,
    service: 'legacy' as const,
    device: 'r1',
    review: () => {},
    go: () => {},
  }
  const html = renderToStaticMarkup(
    <Context.Provider value={plan}>
      <Enrollment />
      <Groups />
      <Credentials />
      <Policies />
      <Zones />
      <Maintenance />
    </Context.Provider>,
  )
  for (const label of [
    'Edge router',
    'Disabled',
    'Automatic collection paused',
    'Shared login',
    'New group',
    'New Legacy policy',
    'Preview move',
    'Schedule maintenance',
  ])
    expect(html).toContain(label)
  expect(html).toContain('type="password"')
  expect(html).not.toContain('ciphertext')
})
