import { Prisma, type McpSettings, type McpToken } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { schemas, toolName } from './catalog'
import { buildQuery } from './query'
import { live } from './security'

export const settings = () =>
  prisma.mcpSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} })
export async function cleanup() {
  const policy = await prisma.mcpSettings.findUnique({ where: { id: 1 } })
  if (policy)
    await prisma.mcpEvent.deleteMany({
      where: { at: { lt: new Date(Date.now() - policy.retention * 86400000) } },
    })
}
export type Context = { config: McpSettings; token: McpToken; ip: string | null; actor?: string }
type Row = { source: string; sid: string; mac: string; status: string; count?: number }
type Result = {
  rows: Row[] | null
  total: number
  uncertainSources: number
  fallback: boolean
  sync: { freshness: string }[] | null
}
export async function invoke(ctx: Context, name: string, input: unknown) {
  const { config, token, ip, actor } = ctx
  const start = Date.now()
  let outcome = 'denied',
    count: number | undefined,
    params: Prisma.InputJsonValue | undefined
  const tool = toolName.safeParse(name)
  try {
    if (!config.enabled || !live(token) || !tool.success || !token.tools.includes(name))
      return { error: 'Tool unavailable' }
    const parsed = schemas[tool.data].safeParse(input)
    if (!parsed.success) {
      outcome = 'invalid'
      return {
        error: 'Invalid arguments',
        fields: parsed.error.issues.map((i) => i.path.join('.')),
      }
    }
    const args = parsed.data
    params = args
    const limit = Math.min(
      'limit' in args ? (args.limit ?? config.pageSize) : config.pageSize,
      config.maxPage,
    )
    const offset = 'offset' in args ? (args.offset ?? 0) : 0
    outcome = 'failed'
    const [result] = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('statement_timeout',${String(config.timeout * 1000)},true)`
        return tx.$queryRaw<Result[]>(buildQuery(tool.data, args, limit))
      },
      { timeout: config.timeout * 1000 + 1000 },
    )
    const rows = (result.rows ?? []).map((row) => {
      if (!row.sid) return row
      const { sid, ...fields } = row
      if (!token.links) return fields
      const aci = row.source === 'aci'
      const search = new URLSearchParams({
        [aci ? 'apic' : 'device']: sid,
        mac: row.mac,
        status: row.status === 'active' ? 'active' : aci ? 'active,historical' : 'all',
      })
      const href = (aci ? '/endpoints' : '/legacy/endpoints') + '?' + search
      return {
        ...fields,
        link: process.env.BETTER_AUTH_URL ? new URL(href, process.env.BETTER_AUTH_URL).href : href,
      }
    })
    count = result.total
    outcome = 'ok'
    return {
      ...result,
      rows,
      nextOffset: offset + rows.length < result.total ? offset + rows.length : null,
      warning:
        result.uncertainSources > 0
          ? 'Some sources are stale or have unknown freshness. Check sync before drawing conclusions.'
          : undefined,
      history:
        name === 'get_endpoint_history'
          ? 'Recorded placements in UTC. Changes between snapshots are inferred.'
          : undefined,
    }
  } catch {
    return { error: 'Query failed or timed out' }
  } finally {
    await prisma.mcpEvent.create({
      data: {
        kind: actor ? 'playground' : 'tool',
        actor,
        tokenId: token.id,
        client: token.name,
        ip,
        tool: tool.success ? tool.data : 'unknown',
        params,
        count,
        duration: Date.now() - start,
        outcome,
      },
    })
  }
}
