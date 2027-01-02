import { expect, test } from 'bun:test'
import { registration } from './validation'
import { registrationFromForm } from './registration'

function read(fields: Record<string, string>, slots: string[] = []) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  for (const slot of slots) form.append('slot', slot)
  return registration.parse(registrationFromForm(form))
}
const identity = { name: ' edge-01 ', ip: '192.0.2.5', status: 'ACTIVE' }
const hardware = {
  '1.kind': 'Switch',
  '1.vendor': 'Cisco',
  '1.height': '1',
  '1.status': 'ACTIVE',
  '1.serial': ' SN-001 ',
}
test('operational hardware and identity have independent form fields', () => {
  expect(
    read({
      ...identity,
      ...hardware,
      mode: 'operational',
      '1.name': 'Unit 1',
      '1.site': 'north',
      '1.rack': 'A',
      '1.position': '12',
    }),
  ).toMatchObject({
    device: { name: 'edge-01', ip: identity.ip },
    hardware: { name: 'Unit 1', site: 'north', serial: 'SN-001', height: 1, position: 12 },
  })
  expect(read({ ...identity, mode: 'operational', '3.existing': 'asset1' }, ['3'])).toMatchObject({
    hardware: 'asset1',
  })
})
test('stack member numbers stay with their hardware after removing a row', () => {
  expect(
    read(
      {
        ...identity,
        ...hardware,
        mode: 'stack',
        'member-1': '3',
        'member-5': '1',
        '5.existing': 'old',
      },
      ['1', '5'],
    ),
  ).toMatchObject({
    members: [
      { member: 3, hardware: { serial: 'SN-001' } },
      { member: 1, hardware: 'old' },
    ],
  })
})
test('spare and unidentified workflows submit only the chosen record', () => {
  const spare = read({
    mode: 'spare',
    'spare.kind': 'Router',
    'spare.vendor': 'Cisco',
    'spare.height': '2',
    ...identity,
  })
  expect(spare).not.toHaveProperty('device')
  const pending = read({ mode: 'unidentified', kind: 'Stack', ...identity, ...hardware })
  expect(pending).not.toHaveProperty('hardware')
  expect(pending).toMatchObject({ device: { kind: 'Stack' } })
})
