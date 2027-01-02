import { expect, mock, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { directories, type DirectoryView } from '@/lib/inventory/foundation/fields'
import type { Registry } from '@/lib/inventory/foundation/registry'

mock.module('@/lib/inventory/foundation/actions', () => ({
  commitInventory: () => {
    throw Error('Unexpected write')
  },
}))
const { Workspace } = await import('./workspace')

const physical = {
  model: 'C9300',
  vendor: 'Cisco',
  name: 'Switch',
  site: null,
  serial: null,
  tag: null,
  ip: null,
  member: null,
  managed: null,
  stack: null,
  rack: null,
  location: null,
  position: null,
  source: null,
  height: 1,
  notes: null,
  updated: '',
  assignedBefore: false,
}
const identity = {
  ip: null,
  site: null,
  zone: 'default',
  platform: null,
  updated: '',
  status: 'ACTIVE',
}
const data: Registry = {
  sites: [],
  racks: [],
  catalog: [],
  zones: [],
  types: [],
  assets: [
    { ...physical, id: 'one', number: 'NET-1', kind: 'Switch', status: 'SPARE' },
    { ...physical, id: 'two', number: 'NET-2', kind: 'Transceiver', status: 'IN_STOCK' },
  ],
  managed: [
    {
      ...identity,
      id: 'stack',
      name: 'Core stack',
      kind: 'Stack',
      members: [{ asset: 'one', member: 1 }],
    },
    { ...identity, id: 'solo', name: 'New branch', kind: 'Standalone', members: [] },
    {
      ...identity,
      id: 'old',
      name: 'Old stack',
      kind: 'Stack',
      status: 'DECOMMISSIONED',
      members: [],
    },
  ],
}

function display(view: DirectoryView, admin = false) {
  return renderToStaticMarkup(
    <Workspace
      data={data}
      view={view}
      section={directories[view].entity}
      changes={null}
      plan={null}
      q=""
      filter=""
      user="reader"
      admin={admin}
    />,
  )
}

test('inventory shortcuts keep the directory constrained to the selected records', () => {
  for (const [view, shown, hidden] of [
    ['stacks', 'Core stack', 'New branch'],
    ['unmapped', 'New branch', 'Core stack'],
    ['spares', 'NET-1', 'NET-2'],
    ['transceivers', 'NET-2', 'NET-1'],
  ] as const) {
    const html = display(view)
    expect(html).toContain(shown)
    expect(html).not.toContain(hidden)
    expect(html).not.toContain('Old stack')
    expect(html).not.toContain('Import CSV')
    expect(html).not.toContain('Add ')
  }
})
test('each shortcut exposes the relevant registration action for admins', () => {
  expect(display('stacks', true)).toContain('Add stack')
  expect(display('unmapped', true)).toContain('Add device')
  expect(display('spares', true)).toContain('Add spare')
  expect(display('transceivers', true)).toContain('Add transceiver')
})
