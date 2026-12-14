import { Prisma } from '@prisma/client'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

export type InterfaceExportWeek = { start: Date; end: Date }

export type WeeklyInterfaceSample = {
  interfaceId: string
  node: string
  ifName: string
  description: string
  weekIndex: number
  adminSt: string
  operSt: string
}

export type WeeklyInterfaceExportRequest = {
  hostId: string
  nodes: string[]
  query: string
}

export function interfaceExportWeeks(count: number, now: Date): InterfaceExportWeek[] {
  return Array.from({ length: count }, (_, index) => ({
    start: new Date(now.getTime() - (count - index) * WEEK_MS),
    end: new Date(now.getTime() - (count - index - 1) * WEEK_MS),
  }))
}

export function buildWeeklyInterfaceSamplesQuery(
  { hostId, nodes, query }: WeeklyInterfaceExportRequest,
  weeks: InterfaceExportWeek[],
): Prisma.Sql {
  const periods = Prisma.join(
    weeks.map(
      ({ start, end }, index) =>
        Prisma.sql`(${index}::integer, ${start}::timestamp, ${end}::timestamp)`,
    ),
  )
  const nodeFilter = nodes.length
    ? Prisma.sql`AND port.node IN (${Prisma.join(nodes)})`
    : Prisma.empty
  const search = `%${query.trim()}%`
  const searchFilter = query.trim()
    ? Prisma.sql`AND (port."ifName" ILIKE ${search} OR port.node ILIKE ${search}
                     OR port.description ILIKE ${search} OR port.dn ILIKE ${search})`
    : Prisma.empty

  // Each lookup can walk the (interfaceId, sampledAt) index backwards and stop
  // at one sample. Missing weeks produce no row and become blank workbook cells.
  return Prisma.sql`
    WITH weeks ("weekIndex", start_at, end_at) AS (VALUES ${periods})
    SELECT port.id AS "interfaceId", port.node, port."ifName", port.description,
           weeks."weekIndex", latest."adminSt", latest."operSt"
    FROM interface_snapshot AS port
    CROSS JOIN weeks
    JOIN LATERAL (
      SELECT sample."adminSt", sample."operSt"
      FROM interface_sample AS sample
      WHERE sample."interfaceId" = port.id
        AND sample."apicHostId" = ${hostId}
        AND sample."sampledAt" > weeks.start_at
        AND sample."sampledAt" <= weeks.end_at
      ORDER BY sample."sampledAt" DESC, sample.id DESC
      LIMIT 1
    ) AS latest ON TRUE
    WHERE port."apicHostId" = ${hostId} ${nodeFilter} ${searchFilter}
  `
}
