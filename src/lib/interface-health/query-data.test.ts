import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import type { Prisma } from '@prisma/client'
import * as React from 'react'
import { buildInterfaceResultsQuery } from './interface-query'
import type { InterfaceHealthPageParams } from './params'

class AuthenticationRequiredError extends Error {}
let authenticationError: unknown = null
const requireSession = mock(async () => {
  if (authenticationError) throw authenticationError
  return { id: 'u1', userName: 'alice' }
})

let hosts = [{ id: 'h1', name: 'Fabric', host: 'apic.local' }]
const apicHostFindMany = mock(async () => hosts)
const apicHostFindFirst = mock(async (args: { select?: Record<string, boolean> }) =>
  args.select?.lastInterfaceSyncAt
    ? { lastInterfaceSyncAt: new Date('2026-01-01T00:00:00Z') }
    : { id: 'h1', name: 'Fabric' },
)

const crcSamples = [
  {
    interfaceId: 'i2',
    sampledAt: new Date('2026-01-01T00:00:00Z'),
    dRxCrcErrors: BigInt(5),
  },
  {
    interfaceId: 'i1',
    sampledAt: new Date('2026-01-02T00:00:00Z'),
    dRxCrcErrors: BigInt(2),
  },
]
const exportSample = {
  sampledAt: new Date('2026-01-05T00:00:00Z'),
  adminSt: 'up',
  operSt: 'up',
  operSpeed: '10G',
  rxBytes: BigInt(10),
  rxPkts: BigInt(11),
  rxErrors: BigInt(12),
  rxDiscards: BigInt(13),
  rxCrcErrors: BigInt(14),
  rxAlignErrors: BigInt(15),
  txBytes: BigInt(20),
  txPkts: BigInt(21),
  txErrors: BigInt(22),
  txDiscards: BigInt(23),
  dRxBytes: BigInt(30),
  dRxErrors: BigInt(31),
  dRxDiscards: BigInt(32),
  dRxCrcErrors: BigInt(33),
  dRxAlignErrors: BigInt(34),
  dTxBytes: BigInt(40),
  dTxErrors: BigInt(41),
  dTxDiscards: BigInt(42),
  internalSecret: 'omit-sample',
  interface: {
    node: 'leaf-1',
    ifName: 'eth1/1',
    usage: 'epg',
    description: 'server',
    dn: 'topology/leaf-1/eth1/1',
    internalSecret: 'omit-interface',
  },
}
const interfaceSampleFindMany = mock(
  async (args: { select?: Record<string, unknown>; include?: Record<string, unknown> }) =>
    args.select?.adminSt ? [exportSample] : crcSamples,
)

const interfaceSnapshotFindUnique = mock(async () => ({
  id: 'i1',
  apicHostId: 'h2',
  node: 'leaf-1',
  ifName: 'eth1/1',
  dn: 'topology/leaf-1/eth1/1',
  usage: 'epg',
  adminSt: 'up',
  operSt: 'up',
  operSpeed: '10G',
  description: '',
  lastLinkStChg: new Date('2026-01-03T00:00:00Z'),
  firstSeenAt: new Date('2026-01-01T00:00:00Z'),
  lastSeenAt: new Date('2026-01-05T00:00:00Z'),
  secret: 'omit-snapshot',
}))
const interfaceSnapshotGroupBy = mock(async () => [{ node: 'leaf-2' }, { node: 'leaf-1' }])
const db = new PGlite()
const queryRaw = mock(async (sql: Prisma.Sql) => (await db.query(sql.text, sql.values)).rows)

beforeAll(async () => {
  for (const migration of [
    '20260619012552_init',
    '20260905133032_add_interface_transceiver',
    '20261215000000_interface_natural_sort',
  ]) {
    await db.exec(
      await readFile(
        new URL(`../../../prisma/migrations/${migration}/migration.sql`, import.meta.url),
        'utf8',
      ),
    )
  }
  await db.exec(`
    INSERT INTO apic_host (id, name, host, "updatedAt") VALUES
      ('h1', 'Fabric', 'fixture-1', now()), ('h2', 'Other fabric', 'fixture-2', now()),
      ('h3', 'Paged fabric', 'fixture-3', now());
    INSERT INTO interface_snapshot
      (id, "apicHostId", dn, node, "ifName", usage, "adminSt", "operSt", "operSpeed",
       "guiCiscoPID", "guiSN", "lastLinkStChg", description)
    VALUES
      ('i1', 'h1', 'topology/leaf-1/eth1/1', 'leaf-1', 'eth1/1', 'epg', 'up', 'up', '10G',
       'SFP-10G-SR-S', 'ACW274905XX', '2026-01-03', ''),
      ('i2', 'h1', 'topology/leaf-2/eth1/2', 'leaf-2', 'eth1/2', 'epg', 'up', 'up', '10G',
       'SFP-10G-SR-S', 'ACW274905XX', '2026-01-03', ''),
      ('i3', 'h2', 'topology/leaf-1/eth1/3', 'leaf-1', 'eth1/3', '', 'up', 'up', '',
       NULL, NULL, '2026-01-05', 'Server');
    INSERT INTO interface_snapshot (id, "apicHostId", dn, node, "ifName")
    SELECT 'page-' || port, 'h3', 'port-' || port, 'leaf-1', 'eth1/' || lpad(port::text, 2, '0')
    FROM generate_series(1, 12) AS port;
    INSERT INTO interface_sample (
      id, "apicHostId", "interfaceId", "sampledAt", "adminSt", "operSt", "operSpeed",
      "rxBytes", "rxPkts", "rxErrors", "rxDiscards", "rxCrcErrors", "rxAlignErrors",
      "txBytes", "txPkts", "txErrors", "txDiscards", "dRxBytes", "dRxErrors", "dRxDiscards",
      "dRxCrcErrors", "dTxBytes", "dTxErrors"
    ) SELECT
      sample.id, 'h1', sample.port, sample.date::timestamp, 'up', sample.oper, '10G',
      10, 0, 1, 0, sample.crc, 0, 20, 0, 2, 0, 3, 4, 5, sample.delta, 6, 7
    FROM (VALUES
      ('old', 'i1', '2026-01-01', 'down', 99, 99),
      ('s1', 'i1', '2026-01-04', 'up', 2, 2),
      ('s2', 'i2', '2026-01-04', 'up', 5, 5)
    ) AS sample (id, port, date, oper, crc, delta);
  `)
}, 30000)

afterAll(() => db.close())

const cacheCalls: Array<{
  key: string[]
  options: { tags: string[]; revalidate: number }
  invocationArgs: unknown[][]
}> = []

mock.module('server-only', () => ({}))
mock.module('@/lib/auth', () => ({
  AuthenticationRequiredError,
  requireSession,
  requireAdmin: async () => ({ id: 'admin', userName: 'admin' }),
}))
mock.module('@/lib/prisma', () => ({
  prisma: {
    apicHost: { findMany: apicHostFindMany, findFirst: apicHostFindFirst },
    interfaceSample: { findMany: interfaceSampleFindMany },
    interfaceSnapshot: {
      groupBy: interfaceSnapshotGroupBy,
      findUnique: interfaceSnapshotFindUnique,
    },
    $queryRaw: queryRaw,
  },
}))
mock.module('next/cache', () => ({
  unstable_cache: (
    fn: (...args: unknown[]) => unknown,
    key: string[],
    options: { tags: string[]; revalidate: number },
  ) => {
    const invocationArgs: unknown[][] = []
    cacheCalls.push({ key, options, invocationArgs })
    return (...args: unknown[]) => {
      invocationArgs.push(args)
      return fn(...args)
    }
  },
  revalidateTag: () => {},
}))
mock.module('react', () => ({ ...React, cache: (fn: unknown) => fn }))

const query = await import('./query')
const { POST: postExport } = await import('@/app/api/interfaces/export/route')

const base: InterfaceHealthPageParams = {
  hostId: 'h1',
  query: '',
  nodes: [],
  page: 1,
  pageSize: 50,
  view: 'all',
  window: '7d',
  counterMode: 'delta',
  sort: { kind: 'natural' },
}

beforeEach(() => {
  authenticationError = null
  hosts = [{ id: 'h1', name: 'Fabric', host: 'apic.local' }]
  cacheCalls.length = 0
  requireSession.mockClear()
  interfaceSampleFindMany.mockClear()
  queryRaw.mockClear()
})

function exportRequest(body: Record<string, unknown>) {
  return new Request('http://localhost/api/interfaces/export', {
    method: 'POST',
    body: JSON.stringify({ apicHostId: 'h1', ...body }),
  })
}

describe('interface export API', () => {
  it('exports the current view and sort without fetching historical samples', async () => {
    const response = await postExport(exportRequest({ scope: 'current', sort: 'rxCrcErrors' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toContain('-current.csv')
    const [header, first, second] = (await response.text()).trimEnd().split('\r\n')
    expect(header).toBe('Node,Interface,Description,Admin,Oper,PID,SN,CRC Δ,Last link change')
    expect(first).toBe('leaf-2,eth1/2,,up,up,SFP-10G-SR-S,ACW274905XX,5,2026-01-03T00:00:00.000Z')
    expect(second).toStartWith('leaf-1,eth1/1,')
    expect(interfaceSampleFindMany).not.toHaveBeenCalled()
    const allRows = await query.getCurrentInterfaceExport({ ...base, page: 2, pageSize: 10 })
    expect(allRows?.rows).toHaveLength(2)
  })

  it('downloads a weekly Excel workbook with a four-week default', async () => {
    const sample = {
      interfaceId: 'i2',
      node: 'leaf-2',
      ifName: 'eth1/2',
      description: 'Uplink',
      weekIndex: 3,
      adminSt: 'up',
      operSt: 'down',
    }
    queryRaw.mockImplementationOnce(async () => [sample])
    const response = await postExport(exportRequest({ scope: 'weekly' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    expect(response.headers.get('Content-Disposition')).toContain('-4-weeks.xlsx')
    expect(new Uint8Array(await response.arrayBuffer()).slice(0, 2)).toEqual(
      new Uint8Array([80, 75]),
    )
  })

  it('validates weekly requests and preserves sample exports for existing callers', async () => {
    const invalid = await postExport(exportRequest({ scope: 'weekly', weeks: 53 }))
    expect(invalid.status).toBe(400)
    const legacy = await postExport(exportRequest({ node: ['leaf-1'] }))
    expect(legacy.status).toBe(200)
    expect((await legacy.text()).startsWith('sampledAt,node,ifName,')).toBe(true)
  })
})

describe('interface health authorization', () => {
  it('maps an unauthenticated session to a purpose read error', async () => {
    authenticationError = new AuthenticationRequiredError('nope')
    await expect(query.getInterfaceOverview('h1')).rejects.toBeInstanceOf(query.InterfaceReadError)
    await expect(query.getInterfaceResults(base)).rejects.toBeInstanceOf(query.InterfaceReadError)
  })

  it('propagates unexpected authorization failures unchanged', async () => {
    authenticationError = new Error('database on fire')
    await expect(query.getInterfaceOverview('h1')).rejects.toThrow('database on fire')
  })
})

describe('resolveInterfaceHost', () => {
  it('selects the requested host', async () => {
    expect(await query.resolveInterfaceHost('h1')).toEqual({
      kind: 'selected',
      host: { id: 'h1', name: 'Fabric', host: 'apic.local' },
      hosts,
    })
  })

  it('redirects to the first host when the request names none', async () => {
    expect(await query.resolveInterfaceHost('')).toEqual({
      kind: 'redirect',
      location: '/interface-health?apic=h1',
      hosts,
    })
  })

  it('reports emptiness when no hosts exist', async () => {
    hosts = []
    expect(await query.resolveInterfaceHost('h1')).toEqual({ kind: 'empty', hosts: [] })
  })
})

describe('getInterfaceStatusDetails', () => {
  it('exposes the record’s actual APIC for subsequent navigation', async () => {
    const details = await query.getInterfaceStatusDetails('i1', 'all')
    expect(details?.apicHostId).toBe('h2')
    expect(details).not.toHaveProperty('secret')
  })
})

describe('getInterfaceOverview', () => {
  it('returns the sync stamp and sorted node filter options without blanks', async () => {
    expect(await query.getInterfaceOverview('h1')).toEqual({
      lastSyncedAt: '2026-01-01T00:00:00.000Z',
      availableNodes: ['leaf-1', 'leaf-2'],
    })
  })

  it('tags the overview with the shared and host-scoped dataset tags', async () => {
    await query.getInterfaceOverview('h1')
    expect(cacheCalls.at(-1)?.options).toEqual({
      tags: ['interfaces:all', 'interfaces:host:h1'],
      revalidate: 28_800,
    })
  })
})

describe('getInterfaceCrcWindow', () => {
  it('returns the aggregate trend and per-interface totals as strings', async () => {
    expect(await query.getInterfaceCrcWindow('h1', '7d')).toEqual({
      trend: [
        { sampledAt: '2026-01-01T00:00:00.000Z', crcErrorsDelta: 5 },
        { sampledAt: '2026-01-02T00:00:00.000Z', crcErrorsDelta: 2 },
      ],
      totals: [
        { interfaceId: 'i2', total: '5' },
        { interfaceId: 'i1', total: '2' },
      ],
    })
  })

  it('keys the window cache by host and window', async () => {
    await query.getInterfaceCrcWindow('h1', '30d')
    expect(cacheCalls.at(-1)?.key).toEqual(['interface-health', 'crc-window', 'h1', '30d'])
  })
})

describe('getInterfaceResults', () => {
  it('passes the requested page to PostgreSQL before loading interface data', async () => {
    const results = await query.getInterfaceResults({
      ...base,
      hostId: 'h3',
      page: 2,
      pageSize: 10,
    })

    const sql = queryRaw.mock.calls.at(-1)?.[0]
    expect(sql?.text).toMatch(/LIMIT \$\d+ OFFSET \$\d+/)
    expect(sql?.values).toContain(10)
    expect(sql?.values).toContain(BigInt(10))
    expect(results.total).toBe(12)
    expect(results.rows.map(({ id }) => id)).toEqual(['page-11', 'page-12'])
  })

  it('serializes rows into safe shapes and drops unselected columns', async () => {
    const results = await query.getInterfaceResults(base)
    expect(results.total).toBe(2)
    expect(results.rows[0]).toEqual({
      id: 'i1',
      node: 'leaf-1',
      ifName: 'eth1/1',
      dn: 'topology/leaf-1/eth1/1',
      usage: 'epg',
      adminSt: 'up',
      operSt: 'up',
      operSpeed: '10G',
      description: '',
      guiCiscoPID: 'SFP-10G-SR-S',
      guiSN: 'ACW274905XX',
      lastLinkStChg: '2026-01-03T00:00:00.000Z',
      lastSampledAt: '2026-01-04T00:00:00.000Z',
      rxBytes: '10',
      rxErrors: '1',
      rxCrcErrors: '2',
      rxAlignErrors: '0',
      txBytes: '20',
      txErrors: '2',
      dRxBytes: '3',
      dRxErrors: '4',
      dRxDiscards: '5',
      dRxCrcErrors: '2',
      dRxAlignErrors: null,
      dTxBytes: '6',
      dTxErrors: '7',
      dTxDiscards: null,
      crcWindowTotal: null,
      hasRecentStateChange: expect.any(Boolean),
    })
    expect(results.rows[0]).not.toHaveProperty('secret')
    expect(results.rows[0]).not.toHaveProperty('samples')
  })

  it('reports natural ordering as an absent sort key', async () => {
    const results = await query.getInterfaceResults(base)
    expect(results.sortKey).toBeNull()
    expect(results.sortDirection).toBe('desc')
    expect(results.rows.map((row) => row.id)).toEqual(['i1', 'i2'])
  })

  it('ranks the CRC view by windowed total and exposes it per row', async () => {
    const results = await query.getInterfaceResults({
      ...base,
      view: 'crc',
      sort: { kind: 'crc-window', direction: 'desc' },
    })
    expect(results.sortKey).toBe('crcWindowTotal')
    expect(results.rows.map((row) => row.id)).toEqual(['i2', 'i1'])
    expect(results.rows.map((row) => row.crcWindowTotal)).toEqual(['5', '2'])
  })

  it('authorizes once when the CRC result cache needs window totals', async () => {
    await query.getInterfaceResults({
      ...base,
      view: 'crc',
      sort: { kind: 'crc-window', direction: 'desc' },
    })

    expect(requireSession).toHaveBeenCalledTimes(1)
  })

  it('keys the result cache by the CRC totals shared with the chart', async () => {
    const params: InterfaceHealthPageParams = {
      ...base,
      view: 'crc',
      sort: { kind: 'crc-window', direction: 'desc' },
    }
    const preloaded = { trend: [], totals: [{ interfaceId: 'i1', total: '9' }] }
    const first = await query.getInterfaceResults(params, preloaded)
    const firstKey = cacheCalls.at(-1)?.key
    await query.getInterfaceResults(params, preloaded)
    expect(cacheCalls.at(-1)?.key).toEqual(firstKey)

    preloaded.totals[0].total = '10'
    const updated = await query.getInterfaceResults(params, preloaded)
    expect(cacheCalls.at(-1)?.key).not.toEqual(firstKey)
    expect(first.rows.map((row) => row.crcWindowTotal)).toEqual(['9'])
    expect(updated.rows.map((row) => row.crcWindowTotal)).toEqual(['10'])
  })

  it('honours an ascending CRC window sort', async () => {
    const results = await query.getInterfaceResults({
      ...base,
      view: 'crc',
      sort: { kind: 'crc-window', direction: 'asc' },
    })
    expect(results.rows.map((row) => row.id)).toEqual(['i1', 'i2'])
    expect(results.sortDirection).toBe('asc')
  })

  it('sorts by a counter column when one is selected', async () => {
    const results = await query.getInterfaceResults({
      ...base,
      sort: { kind: 'counter', sort: { key: 'rxCrcErrors', direction: 'desc', mode: 'delta' } },
    })
    expect(results.sortKey).toBe('rxCrcErrors')
    expect(results.rows.map((row) => row.id)).toEqual(['i2', 'i1'])
  })

  it('pages the sorted rows and keeps the unpaged total', async () => {
    const results = await query.getInterfaceResults({ ...base, pageSize: 10, page: 2 })
    expect(results.total).toBe(2)
    expect(results.page).toBe(2)
    expect(results.rows.map((row) => row.id)).toEqual([])

    const all = await query.getInterfaceResults({ ...base, pageSize: 'all' })
    expect(all.rows).toHaveLength(2)
    expect(cacheCalls).toHaveLength(1)
  })

  it('filters by APIC, nodes, and case-insensitive search and keeps unsampled ports', async () => {
    const filters = { ...base, hostId: 'h2', nodes: ['leaf-1'], query: ' server ' }
    const results = await query.getInterfaceResults(filters)
    expect(results.total).toBe(1)
    expect(results.rows[0]).toMatchObject({ id: 'i3', rxCrcErrors: null, lastSampledAt: null })
    expect((await query.getInterfaceResults({ ...filters, nodes: ['leaf-2'] })).total).toBe(0)
    expect((await query.getInterfaceResults({ ...filters, hostId: 'h1' })).total).toBe(0)
  })

  it('includes both kinds of state changes and applies search to both', async () => {
    const windowStart = new Date('2026-01-04T00:00:00Z')
    const params = { ...base, view: 'state-changed' as const }
    const changed = await queryRaw(buildInterfaceResultsQuery(params, windowStart, '[]'))
    const filtered = await queryRaw(
      buildInterfaceResultsQuery({ ...params, query: 'leaf-2' }, windowStart, '[]'),
    )
    const snapshotChange = await queryRaw(
      buildInterfaceResultsQuery({ ...params, hostId: 'h2', query: '   ' }, windowStart, '[]'),
    )

    expect(changed.map((row) => (row as { id: string }).id)).toEqual(['i1'])
    expect(filtered).toEqual([expect.objectContaining({ id: null, total: 0 })])
    expect(snapshotChange.map((row) => (row as { id: string }).id)).toEqual(['i3'])
  })

  it('keys the result cache by every filter that changes the row set', async () => {
    await query.getInterfaceResults({
      ...base,
      view: 'state-changed',
      window: '30d',
      query: 'eth',
      nodes: ['leaf-1', 'leaf-2'],
      counterMode: 'current',
    })
    expect(cacheCalls.at(-1)?.key).toEqual([
      'interface-health',
      'results',
      'h1',
      'state-changed',
      '30d',
      'eth',
      '["leaf-1","leaf-2"]',
      'natural::desc:current',
      '1',
      '50',
      '',
    ])
    expect(cacheCalls.at(-1)?.options.tags).toEqual(['interfaces:all', 'interfaces:host:h1'])
  })
})

describe('getInterfaceExport', () => {
  it('returns an exact purpose DTO selected from Prisma', async () => {
    const result = await query.getInterfaceExport({
      hostId: 'h1',
      from: null,
      to: null,
      nodes: [],
    })

    expect(result?.samples).toHaveLength(1)
    expect(Object.keys(result!.samples[0]).sort()).toEqual(
      [
        'adminSt',
        'dRxAlignErrors',
        'dRxBytes',
        'dRxCrcErrors',
        'dRxDiscards',
        'dRxErrors',
        'dTxBytes',
        'dTxDiscards',
        'dTxErrors',
        'interface',
        'operSpeed',
        'operSt',
        'rxAlignErrors',
        'rxBytes',
        'rxCrcErrors',
        'rxDiscards',
        'rxErrors',
        'rxPkts',
        'sampledAt',
        'txBytes',
        'txDiscards',
        'txErrors',
        'txPkts',
      ].sort(),
    )
    expect(Object.keys(result!.samples[0].interface).sort()).toEqual(
      ['description', 'dn', 'ifName', 'node', 'usage'].sort(),
    )

    const call = interfaceSampleFindMany.mock.calls.at(-1)?.[0]
    expect(call).toHaveProperty('select')
    expect(call).not.toHaveProperty('include')
  })
})
