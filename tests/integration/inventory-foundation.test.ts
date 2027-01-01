import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { csv, parseRegistration } from '../../src/lib/inventory/foundation/csv'
import { history, readiness, registry } from '../../src/lib/inventory/foundation/registry'

const url = process.env.INVENTORY_TEST_DATABASE_URL
const local =
  url &&
  new URL(url).pathname === '/inventory_test' &&
  ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
const suite = local ? test : test.skip

suite(
  'registry permissions, stock, rack placement, identity history and atomic changes',
  async () => {
    process.env.DATABASE_URL = url!
    const { prisma } = await import('../../src/lib/prisma')
    const { writeRegistry } = await import('../../src/lib/inventory/foundation/write')
    const actor = { id: randomUUID(), role: 'admin', userName: 'Inventory admin' }
    const prefix = actor.id
    const save = (change: unknown) =>
      writeRegistry(actor, { change, reason: 'Rehearsal', ticket: 'IT-123' })
    const type = { entity: 'type', name: prefix }
    await expect(writeRegistry({ ...actor, role: 'member' }, { change: type })).rejects.toThrow(
      'Administrator',
    )
    await save(type)
    for (const name of [prefix + 'A', prefix + 'B'])
      await save({ entity: 'sites', name, classification: prefix })
    let data = await registry(prisma)
    const [a, b] = data.sites.filter((s) => s.classification === prefix)
    await save({ ...a, entity: 'sites', city: 'Jakarta', latitude: -6.2, longitude: 106.8 })
    const rack = await prisma.rack.create({ data: { name: prefix, siteId: a.id, heightU: 42 } })
    const asset = {
      entity: 'assets',
      name: prefix,
      kind: 'Switch',
      vendor: 'Cisco',
      height: 2,
      status: 'SPARE',
      site: a.id,
    }
    await save(asset)
    await save({ ...asset, rack: rack.id, position: 1, serial: prefix })
    await expect(save({ ...asset, rack: rack.id, position: 2 })).rejects.toThrow('overlaps')
    await expect(save({ ...asset, rack: rack.id, site: b.id })).rejects.toThrow('selected site')
    data = await registry(prisma)
    const [first, second] = data.assets.filter((d) => d.name === prefix)
    expect(first.serial).toBeNull()
    expect(first.number).toMatch(/^NET-\d{8,}$/)
    expect(first.number).not.toBe(second.number)
    expect((await history(prisma, 'device', first.id)).events).toHaveLength(1)
    await save({ ...first, entity: 'assets', serial: prefix + '-new' })
    await expect(save({ ...first, entity: 'assets', name: 'stale' })).rejects.toThrow('changed')
    await expect(save({ ...second, entity: 'assets', serial: 'other' })).rejects.toThrow(
      'replacement',
    )
    const ip = '2001:db8:' + prefix.slice(0, 4) + ':' + prefix.slice(4, 8) + '::1'
    const managed = {
      entity: 'managed',
      name: prefix,
      site: b.id,
      kind: 'Standalone',
      ip,
      status: 'ACTIVE',
      members: [],
    }
    await save(managed)
    await expect(save(managed)).rejects.toThrow('already in use')
    const original = (await registry(prisma)).managed.find((d) => d.name === prefix)!
    expect(original.site).toBe(b.id)
    const ids = [first.id, second.id]
    const members = ids.map((asset, i) => ({ asset, member: i + 1 }))
    await save({ ...original, entity: 'managed', kind: 'Stack', members, name: prefix + '-stack' })
    const current = async () => (await registry(prisma)).managed.find((d) => d.id === original.id)!
    expect((await current()).site).toBe(a.id)
    await expect(save({ ...managed, ip: null, members: [members[0]] })).rejects.toThrow()
    await expect(save({ entity: 'move', ids: [first.id], site: b.id })).rejects.toThrow()
    expect((await current()).site).toBe(a.id)
    await save({ entity: 'move', ids, site: b.id, location: 'Store 2' })
    expect((await current()).site).toBe(b.id)
    const moved = await prisma.device.findUniqueOrThrow({ where: { id: second.id } })
    expect(moved.rackId).toBeNull()
    expect(moved.rackPosition).toBeNull()
    const changes = await history(prisma, 'device', second.id)
    expect(changes.events[0]).toMatchObject({
      actor: actor.userName + ' (' + prefix + ')',
      ticket: 'IT-123',
      before: { site_id: a.id },
      after: { site_id: b.id },
    })
    await save({ ...(await current()), entity: 'managed', status: 'DECOMMISSIONED' })
    expect(await current()).toMatchObject({ ip: null, members: [] })
    const h = await history(prisma, 'managed', original.id)
    expect(h.assignments).toHaveLength(2)
    expect(h.assignments.every((a) => a.ended)).toBe(true)
    expect((await history(prisma, 'device', first.id)).assignments[0].managed).toBe(original.id)
    expect(h.periods.map((p) => p.name)).toEqual([prefix + '-stack', prefix])
    expect(h.periods.every((p) => p.ended)).toBe(true)
    await save(managed)
    await expect(
      Promise.resolve(prisma.device.delete({ where: { id: first.id } })),
    ).rejects.toThrow()
    const model = {
      entity: 'catalog',
      model: prefix,
      vendor: 'Cisco',
      kind: 'Switch',
      aliases: [prefix + '-alias'],
      height: 1,
      stackable: true,
    }
    await save(model)
    await expect(save({ ...model, model: prefix + '-alias', aliases: [] })).rejects.toThrow('alias')
    const entry = (await registry(prisma)).catalog.find((m) => m.model === prefix)!
    await save({ ...entry, entity: 'catalog', family: 'Catalyst' })
    expect(() => parseRegistration('managed', 'name,ip\ninvalid,999.1.1.1', data)).toThrow('Row 2')
    expect(() =>
      parseRegistration('assets', 'vendor,kind,serial\nCisco,Switch,' + prefix, data),
    ).toThrow('Duplicate serial')
    expect(csv('assets', [first], data)).toContain(first.number)
    const rows = parseRegistration(
      'assets',
      'name,kind,vendor,site,serial\n' +
        prefix +
        '-csv,Router,Cisco,' +
        a.name +
        ',' +
        prefix +
        '-csv',
      data,
    )
    await expect(save({ entity: 'import', rows: [...rows, ...rows] })).rejects.toThrow('Row 3')
    expect(await prisma.device.count({ where: { name: prefix + '-csv' } })).toBe(0)
    await save({ entity: 'import', rows })
    expect(csv('assets', rows, data)).toContain(a.name)
  },
  30000,
)

suite(
  'migration detects stale previews, preserves stack members and skips retired assignments',
  async () => {
    process.env.DATABASE_URL = url!
    const { prisma } = await import('../../src/lib/prisma')
    const { writeRegistry } = await import('../../src/lib/inventory/foundation/write')
    const prefix = randomUUID()
    const actor = { role: 'admin', userName: 'Admin', id: prefix }
    const ip = '2001:db8:' + prefix.slice(0, 4) + ':' + prefix.slice(4, 8) + '::5'
    const stack = await prisma.deviceStack.create({
      data: { name: prefix, observedManagementIp: ip },
    })
    const asset = {
      name: prefix,
      deviceStackId: stack.id,
      model: 'Stack',
      heightU: 1,
      vendor: 'Cisco',
    }
    for (const i of [2, 1])
      await prisma.device.create({ data: { ...asset, stackMember: i, serialNumber: prefix + i } })
    const plan = async () => readiness(prisma, await registry(prisma))
    const initial = await plan()
    const proposal = initial.proposals.find((p) => p.name === prefix)!
    expect(proposal.members.map((m) => m.member)).toEqual([1, 2])
    expect(proposal.reason).toBe('')
    const adopt = (token: string) => writeRegistry(actor, { change: { entity: 'adopt', token } })
    await prisma.device.update({
      where: { id: proposal.members[0].asset },
      data: { location: 'Room 3' },
    })
    await expect(adopt(initial.token)).rejects.toThrow('changed')
    const preview = await plan()
    await adopt(preview.token)
    await expect(adopt(preview.token)).rejects.toThrow('changed')
    const device = (await registry(prisma)).managed.find((m) => m.name === prefix)!
    expect(device.members).toEqual(proposal.members)
    await writeRegistry(actor, {
      change: { ...device, entity: 'managed', status: 'DECOMMISSIONED' },
    })
    expect((await plan()).proposals.some((p) => p.name === prefix)).toBe(false)
  },
  30000,
)
