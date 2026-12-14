import { Prisma } from '@prisma/client'
import type { InterfaceHealthPageParams } from './params'
import { interfaceCounterSortField, type InterfaceSortDirection } from './sort'
import { buildStateChangedInterfaceIdsQuery } from './state-change-query'

export type InterfaceView = 'all' | 'crc' | 'state-changed'

function orderInterfaces(alias: 'matching' | 'page', direction?: InterfaceSortDirection) {
  const prefix = alias === 'matching' ? Prisma.sql`matching` : Prisma.sql`page`
  const sortDirection = direction === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`
  const byValue = direction ? Prisma.sql`"sortValue" ${sortDirection} NULLS LAST,` : Prisma.empty

  return Prisma.sql`
    ${byValue}
    ${prefix}.node COLLATE interface_natural,
    ${prefix}."ifName" COLLATE interface_natural,
    ${prefix}.node, ${prefix}."ifName", ${prefix}.id
  `
}

export function buildInterfaceResultsQuery(
  params: InterfaceHealthPageParams,
  windowStart: Date,
  crcTotalsJson: string,
): Prisma.Sql {
  const conditions = [Prisma.sql`snapshot."apicHostId" = ${params.hostId}`]
  if (params.nodes.length > 0) {
    conditions.push(Prisma.sql`snapshot.node = ANY(${params.nodes}::text[])`)
  }
  const query = params.query.trim()
  if (query) {
    const pattern = `%${query}%`
    conditions.push(Prisma.sql`(
      snapshot."ifName" ILIKE ${pattern}
      OR snapshot.node ILIKE ${pattern}
      OR snapshot.description ILIKE ${pattern}
      OR snapshot.dn ILIKE ${pattern}
    )`)
  }
  const stateChanged = params.view === 'state-changed'
  if (stateChanged) {
    conditions.push(Prisma.sql`(
      snapshot."lastLinkStChg" >= ${windowStart}
      OR snapshot.id IN (SELECT "interfaceId" FROM state_changes)
    )`)
  }
  const stateChanges = stateChanged
    ? Prisma.sql`state_changes AS MATERIALIZED (
    ${buildStateChangedInterfaceIdsQuery(params.hostId, windowStart)}
  ),`
    : Prisma.empty

  const crcJoin =
    params.view === 'crc'
      ? Prisma.sql`JOIN jsonb_to_recordset(${crcTotalsJson}::jsonb)
        AS crc("interfaceId" text, total numeric) ON crc."interfaceId" = snapshot.id`
      : Prisma.empty
  const crcTotal = params.view === 'crc' ? Prisma.sql`crc.total` : Prisma.sql`NULL::numeric`

  let sortValue = Prisma.sql`NULL::bigint`
  let sortDirection: InterfaceSortDirection | undefined
  let counterJoin = Prisma.empty
  let sampleId = Prisma.empty
  let latestJoin = Prisma.sql`LEFT JOIN LATERAL (
    SELECT sample.*
    FROM interface_sample AS sample
    WHERE sample."interfaceId" = page.id
    ORDER BY sample."sampledAt" DESC
    LIMIT 1
  ) AS latest ON TRUE`
  if (params.sort.kind === 'counter') {
    const field = Prisma.raw(`"${interfaceCounterSortField(params.sort.sort)}"`)
    sortValue = Prisma.sql`counter.value`
    sortDirection = params.sort.sort.direction
    counterJoin = Prisma.sql`LEFT JOIN LATERAL (
      SELECT sample.id, sample.${field} AS value
      FROM interface_sample AS sample
      WHERE sample."interfaceId" = matching.id
      ORDER BY sample."sampledAt" DESC
      LIMIT 1
    ) AS counter ON TRUE`
    sampleId = Prisma.sql`, counter.id AS "sampleId"`
    latestJoin = Prisma.sql`LEFT JOIN interface_sample AS latest ON latest.id = page."sampleId"`
  } else if (params.sort.kind === 'crc-window') {
    sortValue = Prisma.sql`matching."crcWindowTotal"`
    sortDirection = params.sort.direction
  }

  const pagination =
    params.pageSize === 'all'
      ? Prisma.empty
      : Prisma.sql`
    ORDER BY ${orderInterfaces('matching', sortDirection)}
    LIMIT ${params.pageSize} OFFSET ${BigInt(params.page - 1) * BigInt(params.pageSize)}
  `

  // Keep the exact count and page in the same database snapshot. Only the
  // requested rows need their snapshot details and full latest sample.
  return Prisma.sql`
    WITH ${stateChanges} matching AS NOT MATERIALIZED (
      SELECT snapshot.id, snapshot.node, snapshot."ifName", ${crcTotal} AS "crcWindowTotal"
      FROM interface_snapshot AS snapshot
      ${crcJoin}
      WHERE ${Prisma.join(conditions, ' AND ')}
    ), page AS MATERIALIZED (
      SELECT matching.*, ${sortValue} AS "sortValue" ${sampleId}
      FROM matching
      ${counterJoin}
      ${pagination}
    )
    SELECT totals.total, page.id, page.node, page."ifName", page."crcWindowTotal"::text,
      snapshot.dn, snapshot.usage, snapshot."adminSt", snapshot."operSt",
      snapshot."operSpeed", snapshot.description, snapshot."guiCiscoPID", snapshot."guiSN",
      snapshot."lastLinkStChg", latest."sampledAt",
      latest."rxBytes", latest."rxErrors", latest."rxCrcErrors", latest."rxAlignErrors",
      latest."txBytes", latest."txErrors", latest."dRxBytes", latest."dRxErrors",
      latest."dRxDiscards", latest."dRxCrcErrors", latest."dRxAlignErrors",
      latest."dTxBytes", latest."dTxErrors", latest."dTxDiscards"
    FROM (SELECT count(*) AS total FROM matching) AS totals
    LEFT JOIN page ON TRUE
    LEFT JOIN interface_snapshot AS snapshot ON snapshot.id = page.id
    ${latestJoin}
    ORDER BY ${orderInterfaces('page', sortDirection)}
  `
}
