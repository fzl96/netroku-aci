import { afterAll, beforeAll, expect, it } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import * as XLSX from 'xlsx'
import { buildWeeklyInterfaceWorkbook } from './weekly-export'
import {
  buildWeeklyInterfaceSamplesQuery,
  interfaceExportWeeks,
  type WeeklyInterfaceSample,
} from './weekly-export-query'

const db = new PGlite()

beforeAll(async () => {
  await db.exec(
    await readFile(
      new URL('../../../prisma/migrations/20260619012552_init/migration.sql', import.meta.url),
      'utf8',
    ),
  )
  await db.exec(`
    INSERT INTO apic_host (id, name, host, "updatedAt") VALUES
      ('h1', 'One', '192.0.2.1', now()), ('h2', 'Two', '192.0.2.2', now());
    INSERT INTO interface_snapshot (id, "apicHostId", dn, node, "ifName", description) VALUES
      ('i1', 'h1', 'dn1', '101', 'eth1/10', 'Uplink'),
      ('i2', 'h1', 'dn2', '101', 'eth1/2', 'Uplink'),
      ('i3', 'h1', 'dn3', '102', 'eth1/1', 'Uplink'),
      ('i4', 'h2', 'dn4', '101', 'eth1/4', 'Uplink'),
      ('i5', 'h1', 'dn5', '101', 'eth1/5', 'Server'),
      ('i6', 'h1', 'dn6', '101', 'eth1/6', 'Old uplink');
    INSERT INTO interface_sample (
      id, "apicHostId", "interfaceId", "sampledAt", "adminSt", "operSt", "operSpeed",
      "rxBytes", "rxPkts", "rxErrors", "rxDiscards", "rxCrcErrors", "rxAlignErrors",
      "txBytes", "txPkts", "txErrors", "txDiscards"
    ) SELECT
      sample.id, port."apicHostId", port.id, sample.date::timestamp,
      sample.admin, sample.oper, '10G', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
    FROM (VALUES
      ('s1', 'i1', '2026-01-03', 'up', 'up'),
      ('s2', 'i1', '2026-01-08', 'up', 'down'),
      ('s3', 'i1', '2026-01-22', 'down', 'down'),
      ('s4', 'i2', '2026-01-10', 'up', 'up'),
      ('s5', 'i3', '2026-01-22', 'up', 'up'),
      ('s6', 'i4', '2026-01-22', 'up', 'up'),
      ('s7', 'i5', '2026-01-22', 'up', 'up'),
      ('s8', 'i6', '2025-12-31', 'up', 'up'),
      ('s9', 'i1', '2026-01-29', 'up', 'up'),
      ('s10', 'i1', '2026-01-30', 'up', 'down')
    ) AS sample (id, port_id, date, admin, oper)
    JOIN interface_snapshot AS port ON port.id = sample.port_id;
  `)
}, 30000)

afterAll(async () => {
  await db.close()
})

it('picks the latest in-period state and exports one worksheet per matching node', async () => {
  const weeks = interfaceExportWeeks(4, new Date('2026-01-29T00:00:00Z'))
  const sql = buildWeeklyInterfaceSamplesQuery(
    { hostId: 'h1', nodes: ['101', '102'], query: 'uPLINK' },
    weeks,
  )
  const samples = (await db.query<WeeklyInterfaceSample>(sql.text, sql.values)).rows
  expect(samples).toHaveLength(5)

  const workbook = XLSX.read(buildWeeklyInterfaceWorkbook(samples, weeks), { type: 'array' })
  expect(workbook.SheetNames).toEqual(['Node 101', 'Node 102'])
  const [header, first, second] = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets['Node 101'], {
    header: 1,
    defval: '',
  })
  expect(header).toHaveLength(10)
  expect(header.slice(0, 4)).toEqual([
    'Interface',
    'Description',
    'Admin State (Week 1)\n2026-01-01 to 2026-01-08 UTC',
    'Operation State (Week 1)\n2026-01-01 to 2026-01-08 UTC',
  ])
  expect(first).toEqual(['eth1/2', 'Uplink', '', '', 'up', 'up', '', '', '', ''])
  expect(second).toEqual(['eth1/10', 'Uplink', 'up', 'down', '', '', 'down', 'down', 'up', 'up'])
  expect(workbook.Sheets['Node 102'].A2?.v).toBe('eth1/1')

  const oneNode = buildWeeklyInterfaceSamplesQuery(
    { hostId: 'h1', nodes: ['102'], query: '' },
    weeks,
  )
  const filtered = (await db.query<WeeklyInterfaceSample>(oneNode.text, oneNode.values)).rows
  expect(filtered.map((sample) => sample.interfaceId)).toEqual(['i3'])
})
