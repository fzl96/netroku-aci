import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { apicFetch, apicLogin } from './client'
import { prisma } from '@/lib/prisma'

export interface ApicInterfaceRow {
  dn: string
  node: string
  ifName: string
  usage: string
  adminSt: string
  operSt: string
  operSpeed: string
  description: string
  guiCiscoEID: string | null
  guiCiscoPID: string | null
  guiSN: string | null
  lastLinkStChg: Date | null

  rxBytes: bigint
  rxPkts: bigint
  rxErrors: bigint
  rxDiscards: bigint
  rxCrcErrors: bigint
  rxAlignErrors: bigint

  txBytes: bigint
  txPkts: bigint
  txErrors: bigint
  txDiscards: bigint
}

interface L1PhysIfAttrs {
  dn: string
  id: string
  adminSt: string
  usage: string
  descr: string
}

interface EthpmPhysIfAttrs {
  operSt?: string
  operSpeed?: string
  lastLinkStChg?: string
}

// ACI rmonIfIn / rmonIfOut attribute names (Cisco APIC MIM). Note: there is
// no `pkts` field — total packets is ucastPkts + nUcastPkts (nUcastPkts on
// ACI already aggregates multicast + broadcast).
interface RmonIfInAttrs {
  octets?: string
  ucastPkts?: string
  nUcastPkts?: string
  multicastPkts?: string
  broadcastPkts?: string
  errors?: string
  discards?: string
  unknownProtos?: string
}

interface RmonIfOutAttrs {
  octets?: string
  ucastPkts?: string
  nUcastPkts?: string
  multicastPkts?: string
  broadcastPkts?: string
  errors?: string
  discards?: string
}

interface RmonDot3StatsAttrs {
  fCSErrors?: string
  alignmentErrors?: string
  symbolErrors?: string
  frameTooLongs?: string
}

interface RmonEtherStatsAttrs {
  cRCAlignErrors?: string
}

const DN_RE = /topology\/pod-\d+\/node-(\d+)\/sys\/phys-\[([^\]]+)\]/

function parseDn(dn: string): { node: string; ifName: string } {
  const m = DN_RE.exec(dn)
  if (!m) return { node: '', ifName: '' }
  return { node: m[1], ifName: m[2] }
}

function toBigInt(value: string | undefined): bigint {
  if (!value) return BigInt(0)
  try {
    return BigInt(value)
  } catch {
    return BigInt(0)
  }
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

// Any APIC MO node has the shape { <className>: { attributes, children? } }.
// We walk the full subtree because rmon counters nest under ethpmPhysIf, not
// directly under l1PhysIf, and we don't want to assume a specific depth.
interface MoNode {
  [className: string]:
    | {
        attributes: Record<string, string>
        children?: MoNode[]
      }
    | undefined
}

interface PhysIfNode {
  l1PhysIf?: {
    attributes: L1PhysIfAttrs
    children?: MoNode[]
  }
}

// Walk an MO subtree and collect the most-recent attributes seen for each named
// class. We pick the deepest occurrence so an ethpmPhysIf wrapper's children
// override anything on its parent, but in practice each class appears once per
// interface anyway.
function collectByClass(roots: MoNode[]): Map<string, Record<string, string>> {
  const seen = new Map<string, Record<string, string>>()
  const stack: MoNode[] = [...roots]

  while (stack.length > 0) {
    const node = stack.pop()!
    for (const className of Object.keys(node)) {
      const mo = node[className]
      if (!mo) continue
      seen.set(className, mo.attributes)
      if (mo.children?.length) stack.push(...mo.children)
    }
  }

  return seen
}

export function parseInterfaceRows(imdata: PhysIfNode[]): ApicInterfaceRow[] {
  const rows: ApicInterfaceRow[] = []

  for (const item of imdata) {
    const phys = item.l1PhysIf
    if (!phys) continue

    const { dn, adminSt, usage, descr } = phys.attributes
    const { node, ifName } = parseDn(dn)

    const attrsByClass = collectByClass(phys.children ?? [])
    const fcot = attrsByClass.get('ethpmFcot')
    const ethpm = (attrsByClass.get('ethpmPhysIf') ?? {}) as EthpmPhysIfAttrs
    const rmonIn = (attrsByClass.get('rmonIfIn') ?? {}) as RmonIfInAttrs
    const rmonOut = (attrsByClass.get('rmonIfOut') ?? {}) as RmonIfOutAttrs
    const dot3 = (attrsByClass.get('rmonDot3Stats') ?? {}) as RmonDot3StatsAttrs
    const ether = (attrsByClass.get('rmonEtherStats') ?? {}) as RmonEtherStatsAttrs

    // alignmentErrors lives on rmonDot3Stats; rmonEtherStats.cRCAlignErrors is
    // the combined CRC+align field per RFC 2819 — use it as a fallback only.
    const alignFallback = toBigInt(ether.cRCAlignErrors)

    // ACI's rmonIfIn / rmonIfOut don't expose a single `pkts` total — sum
    // unicast + non-unicast (nUcastPkts already aggregates mcast + bcast).
    const rxPkts = toBigInt(rmonIn.ucastPkts) + toBigInt(rmonIn.nUcastPkts)
    const txPkts = toBigInt(rmonOut.ucastPkts) + toBigInt(rmonOut.nUcastPkts)

    rows.push({
      dn,
      node,
      ifName,
      usage: usage ?? '',
      adminSt: adminSt ?? '',
      operSt: ethpm.operSt ?? '',
      operSpeed: ethpm.operSpeed ?? '',
      description: descr ?? '',
      guiCiscoEID: fcot?.guiCiscoEID?.trim() || null,
      guiCiscoPID: fcot?.guiCiscoPID?.trim() || null,
      guiSN: fcot?.guiSN?.trim() || null,
      lastLinkStChg: parseDate(ethpm.lastLinkStChg),
      rxBytes: toBigInt(rmonIn.octets),
      rxPkts,
      rxErrors: toBigInt(rmonIn.errors),
      rxDiscards: toBigInt(rmonIn.discards),
      rxCrcErrors: toBigInt(dot3.fCSErrors),
      rxAlignErrors:
        dot3.alignmentErrors !== undefined ? toBigInt(dot3.alignmentErrors) : alignFallback,
      txBytes: toBigInt(rmonOut.octets),
      txPkts,
      txErrors: toBigInt(rmonOut.errors),
      txDiscards: toBigInt(rmonOut.discards),
    })
  }

  return rows
}

/**
 * Compute counter deltas against a previous sample.
 * Returns null for any counter that decreased — that signals a switch reboot or
 * counter clear, and we don't try to guess what was lost between samples.
 */
export function computeDelta(current: bigint, previous: bigint | null): bigint | null {
  if (previous === null) return null
  if (current < previous) return null
  return current - previous
}

export async function fetchInterfacesFromApic(
  host: string,
  username: string,
  plaintextPassword: string,
): Promise<ApicInterfaceRow[]> {
  const token = await apicLogin(host, username, plaintextPassword)

  const path =
    '/api/node/class/l1PhysIf.json' +
    '?rsp-subtree=full' +
    '&rsp-subtree-class=ethpmPhysIf,ethpmFcot,rmonIfIn,rmonIfOut,rmonDot3Stats,rmonEtherStats'

  const res = await apicFetch(host, path, { token })
  if (!res.ok) throw new Error(`APIC GET ${path} failed: ${res.status}`)
  const data = (await res.json()) as { imdata?: PhysIfNode[] }

  return parseInterfaceRows(data.imdata ?? [])
}

const INTERFACES_CHUNK_SIZE = 1_000
const INTERFACES_TRANSACTION_TIMEOUT_MS = 30_000

interface InterfaceMutationClient {
  $queryRaw: Prisma.TransactionClient['$queryRaw']
  interfaceSnapshot: Pick<Prisma.TransactionClient['interfaceSnapshot'], 'count'>
  interfaceSample: Pick<Prisma.TransactionClient['interfaceSample'], 'createMany'>
  apicHost: Pick<Prisma.TransactionClient['apicHost'], 'update'>
}

export interface InterfaceWriteClient {
  $transaction<T>(
    fn: (tx: InterfaceMutationClient) => Promise<T>,
    options?: { timeout?: number },
  ): Promise<T>
}

export interface ResyncInterfacesArgs {
  apicHostId: string
  host: string
  username: string
  password: string
}

/**
 * Fetch interface counters from APIC and persist them for one host.
 * Writes the current snapshots and a sample per interface in one transaction.
 * Returns the number of unique interfaces synced and the host's total snapshot count.
 */
export async function resyncInterfaces(
  args: ResyncInterfacesArgs,
): Promise<{ synced: number; total: number }> {
  const { apicHostId, host, username, password } = args

  const rows = await fetchInterfacesFromApic(host, username, password)

  // Deduplicate by DN — defensive, the class query shouldn't return dupes but be paranoid
  const deduped = new Map<string, (typeof rows)[number]>()
  for (const row of rows) deduped.set(row.dn, row)
  const uniqueRows = Array.from(deduped.values()).filter((r) => r.dn)

  const { total } = await executeInterfaceResyncWrites(prisma, apicHostId, uniqueRows)

  return { synced: uniqueRows.length, total }
}

type InterfaceBaseline = {
  id: string
  dn: string
  rxBytes: bigint | null
  rxErrors: bigint | null
  rxDiscards: bigint | null
  rxCrcErrors: bigint | null
  rxAlignErrors: bigint | null
  txBytes: bigint | null
  txErrors: bigint | null
  txDiscards: bigint | null
}

async function upsertInterfaceSnapshots(
  tx: InterfaceMutationClient,
  apicHostId: string,
  rows: ApicInterfaceRow[],
  sampledAt: Date,
): Promise<InterfaceBaseline[]> {
  const payload = JSON.stringify(
    rows.map((row) => ({
      id: randomUUID(),
      dn: row.dn,
      node: row.node,
      ifName: row.ifName,
      usage: row.usage,
      adminSt: row.adminSt,
      operSt: row.operSt,
      operSpeed: row.operSpeed,
      description: row.description,
      guiCiscoEID: row.guiCiscoEID,
      guiCiscoPID: row.guiCiscoPID,
      guiSN: row.guiSN,
      lastLinkStChg: row.lastLinkStChg,
    })),
  )

  return tx.$queryRaw<InterfaceBaseline[]>(Prisma.sql`
    WITH upserted AS (
      INSERT INTO interface_snapshot (
        id, "apicHostId", dn, node, "ifName", usage, "adminSt", "operSt", "operSpeed", description,
        "guiCiscoEID", "guiCiscoPID", "guiSN", "lastLinkStChg", "firstSeenAt", "lastSeenAt"
      )
      SELECT incoming.id, ${apicHostId}, incoming.dn, incoming.node, incoming."ifName", incoming.usage,
        incoming."adminSt", incoming."operSt", incoming."operSpeed", incoming.description,
        incoming."guiCiscoEID", incoming."guiCiscoPID", incoming."guiSN", incoming."lastLinkStChg",
        ${sampledAt}, ${sampledAt}
      FROM jsonb_to_recordset(${payload}::jsonb) AS incoming (
        id text, dn text, node text, "ifName" text, usage text, "adminSt" text,
        "operSt" text, "operSpeed" text, description text, "guiCiscoEID" text, "guiCiscoPID" text,
        "guiSN" text, "lastLinkStChg" timestamp
      )
      ON CONFLICT ("apicHostId", dn) DO UPDATE SET
        node = EXCLUDED.node, "ifName" = EXCLUDED."ifName", usage = EXCLUDED.usage,
        "adminSt" = EXCLUDED."adminSt", "operSt" = EXCLUDED."operSt", "operSpeed" = EXCLUDED."operSpeed",
        description = EXCLUDED.description, "guiCiscoEID" = EXCLUDED."guiCiscoEID",
        "guiCiscoPID" = EXCLUDED."guiCiscoPID", "guiSN" = EXCLUDED."guiSN",
        "lastLinkStChg" = EXCLUDED."lastLinkStChg", "lastSeenAt" = EXCLUDED."lastSeenAt"
      RETURNING id, dn
    )
    SELECT upserted.id, upserted.dn, previous.*
    FROM upserted
    LEFT JOIN LATERAL (
      SELECT sample."rxBytes", sample."rxErrors", sample."rxDiscards", sample."rxCrcErrors",
        sample."rxAlignErrors", sample."txBytes", sample."txErrors", sample."txDiscards"
      FROM interface_sample AS sample
      WHERE sample."interfaceId" = upserted.id
      ORDER BY sample."sampledAt" DESC
      LIMIT 1
    ) AS previous ON TRUE
  `)
}

export async function executeInterfaceResyncWrites(
  db: InterfaceWriteClient,
  apicHostId: string,
  uniqueRows: ApicInterfaceRow[],
  now?: Date,
): Promise<{ total: number }> {
  return db.$transaction(
    async (tx) => {
      // Serialize writes per host so each batch sees the previous committed samples.
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM apic_host WHERE id = ${apicHostId} FOR NO KEY UPDATE
      `)
      const sampledAt = now ?? new Date()

      for (let offset = 0; offset < uniqueRows.length; offset += INTERFACES_CHUNK_SIZE) {
        const batch = uniqueRows.slice(offset, offset + INTERFACES_CHUNK_SIZE)
        const baselines = await upsertInterfaceSnapshots(tx, apicHostId, batch, sampledAt)
        const byDn = new Map(baselines.map((baseline) => [baseline.dn, baseline]))

        await tx.interfaceSample.createMany({
          data: batch.map((row) => {
            const previous = byDn.get(row.dn)!
            return {
              apicHostId,
              interfaceId: previous.id,
              sampledAt,
              adminSt: row.adminSt,
              operSt: row.operSt,
              operSpeed: row.operSpeed,
              guiCiscoEID: row.guiCiscoEID,
              guiCiscoPID: row.guiCiscoPID,
              guiSN: row.guiSN,
              rxBytes: row.rxBytes,
              rxPkts: row.rxPkts,
              rxErrors: row.rxErrors,
              rxDiscards: row.rxDiscards,
              rxCrcErrors: row.rxCrcErrors,
              rxAlignErrors: row.rxAlignErrors,
              txBytes: row.txBytes,
              txPkts: row.txPkts,
              txErrors: row.txErrors,
              txDiscards: row.txDiscards,
              dRxBytes: computeDelta(row.rxBytes, previous.rxBytes),
              dRxErrors: computeDelta(row.rxErrors, previous.rxErrors),
              dRxDiscards: computeDelta(row.rxDiscards, previous.rxDiscards),
              dRxCrcErrors: computeDelta(row.rxCrcErrors, previous.rxCrcErrors),
              dRxAlignErrors: computeDelta(row.rxAlignErrors, previous.rxAlignErrors),
              dTxBytes: computeDelta(row.txBytes, previous.txBytes),
              dTxErrors: computeDelta(row.txErrors, previous.txErrors),
              dTxDiscards: computeDelta(row.txDiscards, previous.txDiscards),
            }
          }),
        })
      }

      await tx.apicHost.update({
        where: { id: apicHostId },
        data: { lastInterfaceSyncAt: sampledAt },
        select: { id: true },
      })

      const total = await tx.interfaceSnapshot.count({ where: { apicHostId } })
      return { total }
    },
    { timeout: INTERFACES_TRANSACTION_TIMEOUT_MS },
  )
}
