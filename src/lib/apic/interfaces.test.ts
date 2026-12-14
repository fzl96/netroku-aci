import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PGlite, types } from '@electric-sql/pglite'
import type { Prisma } from '@prisma/client'
import {
  computeDelta,
  executeInterfaceResyncWrites,
  parseInterfaceRows,
  type InterfaceWriteClient,
  type ApicInterfaceRow,
} from './interfaces'

const b = (n: string | number): bigint => BigInt(n)

describe('computeDelta', () => {
  it('returns null when previous is null (first sample)', () => {
    expect(computeDelta(b(100), null)).toBeNull()
  })

  it('returns the arithmetic difference for monotonic counters', () => {
    expect(computeDelta(b(150), b(100))).toBe(b(50))
    expect(computeDelta(b(100), b(100))).toBe(b(0))
  })

  it('returns null on counter reset (current < previous)', () => {
    expect(computeDelta(b(50), b(100))).toBeNull()
    expect(computeDelta(b(0), b(1))).toBeNull()
  })

  it('handles very large BigInts without overflow', () => {
    const a = b('18000000000000000000')
    const c = b('17999999999999999000')
    expect(computeDelta(a, c)).toBe(b(1000))
  })
})

describe('parseInterfaceRows', () => {
  it('returns an empty array for empty input', () => {
    expect(parseInterfaceRows([])).toEqual([])
  })

  it('parses node and ifName out of the DN', () => {
    const rows = parseInterfaceRows([
      {
        l1PhysIf: {
          attributes: {
            dn: 'topology/pod-1/node-201/sys/phys-[eth1/4]',
            id: 'eth1/4',
            adminSt: 'up',
            usage: 'epg',
            descr: '',
          },
          children: [],
        },
      },
    ])
    expect(rows[0].node).toBe('201')
    expect(rows[0].ifName).toBe('eth1/4')
    expect(rows[0].usage).toBe('epg')
    expect(rows[0].adminSt).toBe('up')
    expect(rows[0].guiCiscoEID).toBeNull()
    expect(rows[0].guiCiscoPID).toBeNull()
    expect(rows[0].guiSN).toBeNull()
  })

  it('reads counters from rmon classes nested under ethpmPhysIf', () => {
    const rows = parseInterfaceRows([
      {
        l1PhysIf: {
          attributes: {
            dn: 'topology/pod-1/node-101/sys/phys-[eth1/1]',
            id: 'eth1/1',
            adminSt: 'up',
            usage: 'epg',
            descr: 'uplink to host',
          },
          children: [
            {
              ethpmPhysIf: {
                attributes: {
                  operSt: 'up',
                  operSpeed: '25G',
                  lastLinkStChg: '2026-05-01T00:00:00.000Z',
                },
                children: [
                  {
                    ethpmFcot: {
                      attributes: {
                        guiCiscoEID: '10Gbase-SR-S',
                        guiCiscoPID: 'SFP-10G-SR-S        ',
                        guiSN: 'ACW274905XX     ',
                      },
                    },
                  },
                  {
                    rmonIfIn: {
                      attributes: {
                        octets: '1234567890',
                        ucastPkts: '100',
                        nUcastPkts: '7',
                        errors: '7',
                        discards: '3',
                      },
                    },
                  },
                  {
                    rmonIfOut: {
                      attributes: {
                        octets: '987654321',
                        ucastPkts: '80',
                        nUcastPkts: '0',
                        errors: '0',
                        discards: '1',
                      },
                    },
                  },
                  { rmonDot3Stats: { attributes: { fCSErrors: '42', alignmentErrors: '6' } } },
                ],
              },
            },
          ],
        },
      },
    ])

    const row = rows[0]
    expect(row.guiCiscoEID).toBe('10Gbase-SR-S')
    expect(row.guiCiscoPID).toBe('SFP-10G-SR-S')
    expect(row.guiSN).toBe('ACW274905XX')
    expect(row.operSt).toBe('up')
    expect(row.operSpeed).toBe('25G')
    expect(row.lastLinkStChg?.toISOString()).toBe('2026-05-01T00:00:00.000Z')
    expect(row.rxBytes).toBe(b(1234567890))
    expect(row.rxPkts).toBe(b(107))
    expect(row.rxErrors).toBe(b(7))
    expect(row.rxDiscards).toBe(b(3))
    expect(row.rxCrcErrors).toBe(b(42))
    expect(row.rxAlignErrors).toBe(b(6))
    expect(row.txBytes).toBe(b(987654321))
    expect(row.txPkts).toBe(b(80))
    expect(row.txErrors).toBe(b(0))
    expect(row.txDiscards).toBe(b(1))
    expect(row.description).toBe('uplink to host')
  })

  it('falls back to rmonEtherStats.cRCAlignErrors when rmonDot3Stats.alignmentErrors is missing', () => {
    const rows = parseInterfaceRows([
      {
        l1PhysIf: {
          attributes: {
            dn: 'topology/pod-1/node-101/sys/phys-[eth1/2]',
            id: 'eth1/2',
            adminSt: 'up',
            usage: '',
            descr: '',
          },
          children: [
            {
              ethpmPhysIf: {
                attributes: {},
                children: [
                  { rmonDot3Stats: { attributes: { fCSErrors: '4' } } },
                  { rmonEtherStats: { attributes: { cRCAlignErrors: '9' } } },
                ],
              },
            },
          ],
        },
      },
    ])
    expect(rows[0].rxCrcErrors).toBe(b(4))
    expect(rows[0].rxAlignErrors).toBe(b(9))
  })

  it('also handles rmon children flattened directly under l1PhysIf (defensive)', () => {
    // Some MIT response shapes — particularly when querying via /api/mo with
    // certain subtree options — flatten the tree. We should still find them.
    const rows = parseInterfaceRows([
      {
        l1PhysIf: {
          attributes: {
            dn: 'topology/pod-1/node-101/sys/phys-[eth1/3]',
            id: 'eth1/3',
            adminSt: 'up',
            usage: 'epg',
            descr: '',
          },
          children: [
            {
              rmonIfIn: {
                attributes: {
                  octets: '500',
                  ucastPkts: '3',
                  nUcastPkts: '1',
                  errors: '11',
                  discards: '0',
                },
              },
            },
            {
              rmonIfOut: {
                attributes: {
                  octets: '600',
                  ucastPkts: '4',
                  nUcastPkts: '1',
                  errors: '0',
                  discards: '0',
                },
              },
            },
          ],
        },
      },
    ])
    expect(rows[0].rxBytes).toBe(b(500))
    expect(rows[0].rxPkts).toBe(b(4))
    expect(rows[0].rxErrors).toBe(b(11))
    expect(rows[0].txBytes).toBe(b(600))
  })

  it('coerces a malformed lastLinkStChg to null', () => {
    const rows = parseInterfaceRows([
      {
        l1PhysIf: {
          attributes: {
            dn: 'topology/pod-1/node-101/sys/phys-[eth1/9]',
            id: 'eth1/9',
            adminSt: 'up',
            usage: '',
            descr: '',
          },
          children: [
            {
              ethpmPhysIf: {
                attributes: { operSt: 'down', operSpeed: 'unknown', lastLinkStChg: 'not-a-date' },
              },
            },
          ],
        },
      },
    ])
    expect(rows[0].lastLinkStChg).toBeNull()
  })

  it('normalizes blank and missing transceiver attributes to null', () => {
    const [row] = parseInterfaceRows([
      {
        l1PhysIf: {
          attributes: {
            dn: 'topology/pod-1/node-101/sys/phys-[eth1/1]',
            id: 'eth1/1',
            adminSt: 'up',
            usage: '',
            descr: '',
          },
          children: [{ ethpmFcot: { attributes: { guiCiscoEID: '', guiCiscoPID: '   ' } } }],
        },
      },
    ])
    expect(row.guiCiscoEID).toBeNull()
    expect(row.guiCiscoPID).toBeNull()
    expect(row.guiSN).toBeNull()
  })

  it('skips items without an l1PhysIf payload', () => {
    const rows = parseInterfaceRows([{} as Parameters<typeof parseInterfaceRows>[0][number]])
    expect(rows).toEqual([])
  })
})

describe('executeInterfaceResyncWrites', () => {
  const db = new PGlite({ parsers: { [types.INT8]: BigInt } })
  const hostId = 'host-1'
  const firstSync = new Date('2026-06-19T00:00:00Z')
  const secondSync = new Date('2026-06-20T00:00:00Z')
  const thirdSync = new Date('2026-06-21T00:00:00Z')
  const row: ApicInterfaceRow = {
    dn: 'topology/pod-1/node-101/sys/phys-[eth1/1]',
    node: '101',
    ifName: 'eth1/1',
    usage: '',
    adminSt: 'up',
    operSt: 'up',
    operSpeed: '25G',
    description: '',
    guiCiscoEID: '10Gbase-SR-S',
    guiCiscoPID: 'SFP-10G-SR-S',
    guiSN: 'ACW274905XX',
    lastLinkStChg: firstSync,
    rxBytes: b(1),
    rxPkts: b(1),
    rxErrors: b(0),
    rxDiscards: b(0),
    rxCrcErrors: b(0),
    rxAlignErrors: b(0),
    txBytes: b(1),
    txPkts: b(1),
    txErrors: b(0),
    txDiscards: b(0),
  }

  beforeAll(async () => {
    for (const migration of ['20260619012552_init', '20260905133032_add_interface_transceiver']) {
      await db.exec(
        await readFile(
          new URL(`../../../prisma/migrations/${migration}/migration.sql`, import.meta.url),
          'utf8',
        ),
      )
    }
    await db.exec(`
      INSERT INTO apic_host (id, name, host, "updatedAt")
      VALUES ('host-1', 'Fixture', 'fixture', now())
    `)
  }, 30_000)

  beforeEach(async () => {
    await db.exec(
      'TRUNCATE interface_snapshot CASCADE; UPDATE apic_host SET "lastInterfaceSyncAt" = NULL',
    )
  })

  afterAll(() => db.close())

  function testWriter() {
    const batchSizes: number[] = []
    const sql: string[] = []
    const writer = {
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>, options?: { timeout?: number }) => {
        expect(options).toEqual({ timeout: 30_000 })
        return db.transaction(async (tx) =>
          fn({
            $queryRaw: async (query: Prisma.Sql) => {
              sql.push(query.text)
              return (await tx.query(query.text, query.values)).rows
            },
            interfaceSample: {
              createMany: async ({ data }: { data: Prisma.InterfaceSampleCreateManyInput[] }) => {
                batchSizes.push(data.length)
                const payload = JSON.stringify(
                  data.map((sample) => ({ id: randomUUID(), ...sample })),
                  (_, value) => (typeof value === 'bigint' ? value.toString() : value),
                )
                await tx.query(
                  `
                INSERT INTO interface_sample
                SELECT * FROM jsonb_populate_recordset(NULL::interface_sample, $1::jsonb)
              `,
                  [payload],
                )
              },
            },
            apicHost: {
              update: async (args: {
                where: { id: string }
                data: { lastInterfaceSyncAt: Date }
              }) => {
                await tx.query('UPDATE apic_host SET "lastInterfaceSyncAt" = $1 WHERE id = $2', [
                  args.data.lastInterfaceSyncAt,
                  args.where.id,
                ])
              },
            },
            interfaceSnapshot: {
              count: async ({ where }: { where: { apicHostId: string } }) => {
                const result = await tx.query<{ total: number }>(
                  'SELECT count(*)::int AS total FROM interface_snapshot WHERE "apicHostId" = $1',
                  [where.apicHostId],
                )
                return result.rows[0].total
              },
            },
          }),
        )
      },
    } as InterfaceWriteClient

    return { writer, sql, batchSizes }
  }

  it('preserves snapshot identity and first-seen time, and computes deltas from the latest sample', async () => {
    const { writer } = testWriter()
    const identity = {
      guiCiscoEID: row.guiCiscoEID,
      guiCiscoPID: row.guiCiscoPID,
      guiSN: row.guiSN,
    }
    await expect(executeInterfaceResyncWrites(writer, hostId, [row], firstSync)).resolves.toEqual({
      total: 1,
    })
    const original = (await db.query('SELECT * FROM interface_snapshot')).rows[0]
    expect(original).toMatchObject(identity)

    const replacement = {
      guiCiscoEID: '10Gbase-LR',
      guiCiscoPID: 'SFP-10G-LR',
      guiSN: 'NEW-SERIAL',
    }
    await executeInterfaceResyncWrites(
      writer,
      hostId,
      [{ ...row, ...replacement, rxBytes: b(10) }],
      secondSync,
    )
    expect((await db.query('SELECT * FROM interface_snapshot')).rows[0]).toMatchObject(replacement)

    const removed = { guiCiscoEID: null, guiCiscoPID: null, guiSN: null }
    await executeInterfaceResyncWrites(
      writer,
      hostId,
      [{ ...row, ...removed, rxBytes: b(12), txBytes: b(0) }],
      thirdSync,
    )

    expect((await db.query('SELECT * FROM interface_snapshot')).rows).toEqual([
      expect.objectContaining({ ...original, ...removed, lastSeenAt: thirdSync }),
    ])
    expect(
      (
        await db.query(
          'SELECT "sampledAt", "operSpeed", "guiCiscoEID", "guiCiscoPID", "guiSN", "dRxBytes", "dTxBytes" FROM interface_sample ORDER BY "sampledAt"',
        )
      ).rows,
    ).toEqual([
      { ...identity, sampledAt: firstSync, operSpeed: '25G', dRxBytes: null, dTxBytes: null },
      { ...replacement, sampledAt: secondSync, operSpeed: '25G', dRxBytes: b(9), dTxBytes: b(0) },
      { ...removed, sampledAt: thirdSync, operSpeed: '25G', dRxBytes: b(2), dTxBytes: null },
    ])
  })

  it('batches snapshot and sample writes and does not advance the timestamp after a later batch fails', async () => {
    const { writer, sql, batchSizes } = testWriter()
    const rows = Array.from({ length: 1_001 }, (_, index) => ({
      ...row,
      dn: `fixture-port-${index}`,
    }))
    await expect(executeInterfaceResyncWrites(writer, hostId, rows, firstSync)).resolves.toEqual({
      total: 1_001,
    })
    expect(batchSizes).toEqual([1_000, 1])
    expect(sql).toHaveLength(3)
    expect(sql[0]).toContain('FOR NO KEY UPDATE')
    expect(
      sql.slice(1).every((query) => query.includes('JOIN LATERAL') && query.includes('LIMIT 1')),
    ).toBe(true)

    const failingRows = rows.map((row) => ({ ...row, description: 'should roll back' }))
    failingRows[1_000].rxBytes = b('9223372036854775808')
    await expect(
      executeInterfaceResyncWrites(writer, hostId, failingRows, secondSync),
    ).rejects.toThrow(/out of range/)
    expect(batchSizes).toEqual([1_000, 1, 1_000, 1])
    expect((await db.query('SELECT count(*) AS total FROM interface_sample')).rows).toEqual([
      { total: b(1_001) },
    ])
    expect((await db.query('SELECT DISTINCT description FROM interface_snapshot')).rows).toEqual([
      { description: '' },
    ])
    expect((await db.query('SELECT "lastInterfaceSyncAt" FROM apic_host')).rows).toEqual([
      { lastInterfaceSyncAt: firstSync },
    ])
  })
})
