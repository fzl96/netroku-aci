'use server'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { requireAdmin } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { configSchema, tokenSchema } from './catalog'
import { digest, issue, validNetwork } from './security'
import { invoke, settings, cleanup } from './service'

const id = z.string().min(1).max(100)
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('config'), data: configSchema }),
  z.strictObject({ action: z.literal('create'), data: tokenSchema }),
  z.strictObject({ action: z.literal('edit'), id, data: tokenSchema }),
  z.strictObject({ action: z.literal('rotate'), id }),
  z.strictObject({ action: z.literal('revoke'), id }),
])
export async function manage(input: unknown) {
  const actor = (await requireAdmin()).id
  const parsed = command.safeParse(input)
  if (!parsed.success)
    return {
      error:
        'Check limits, expiration, token name and tool selection. Page size must fit the maximum.',
    }
  const c = parsed.data
  const secret = c.action === 'create' || c.action === 'rotate' ? issue() : undefined
  if ('data' in c && 'networks' in c.data) {
    if (!c.data.networks.every(validNetwork))
      return { error: 'Check IP addresses and CIDR ranges.' }
    if (c.data.expiresAt && Date.parse(c.data.expiresAt) <= Date.now())
      return { error: 'Choose a future expiration.' }
  }
  try {
    await prisma.$transaction(async (tx) => {
      let tokenId: string | undefined,
        client = 'Settings'
      if (c.action === 'config') {
        await tx.mcpSettings.upsert({ where: { id: 1 }, create: c.data, update: c.data })
      } else {
        const token =
          c.action === 'create'
            ? await tx.mcpToken.create({ data: { ...c.data, digest: digest(secret!) } })
            : await tx.mcpToken.update({
                where: { id: c.id, revokedAt: null },
                data:
                  c.action === 'edit'
                    ? c.data
                    : c.action === 'rotate'
                      ? { digest: digest(secret!) }
                      : { revokedAt: new Date() },
              })
        tokenId = token.id
        client = token.name
      }
      await tx.mcpEvent.create({
        data: { actor, kind: 'admin', client, tokenId, tool: c.action, outcome: 'ok', duration: 0 },
      })
    })
  } catch (e) {
    return {
      error:
        e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
          ? 'Token name already exists.'
          : 'Unable to save. Refresh and try again.',
    }
  }
  if (c.action === 'config') await cleanup()
  return { secret }
}
export async function simulate(tokenId: string, name: string, args: unknown) {
  const actor = (await requireAdmin()).id
  const token = await prisma.mcpToken.findUniqueOrThrow({ where: { id: id.parse(tokenId) } })
  return invoke(
    { config: await settings(), token, actor, ip: null },
    z.string().max(80).parse(name),
    args,
  )
}
export async function readPanel(input: unknown) {
  await requireAdmin()
  const { days, filter, page } = z
    .strictObject({
      days: z.union([z.literal(1), z.literal(7), z.literal(30)]),
      filter: z.string().max(100),
      page: z.number().int().nonnegative().max(100000),
    })
    .parse(input)
  const since = new Date(Date.now() - days * 86400000)
  const at = { gte: since }
  const where = { at, kind: 'tool' }
  const contains = { contains: filter, mode: 'insensitive' as const }
  const [config, tokens, events, metrics, topTools, clients, denied, timeline, recent] =
    await Promise.all([
      settings(),
      prisma.mcpToken.findMany({ omit: { digest: true }, orderBy: { createdAt: 'desc' } }),
      prisma.mcpEvent.findMany({
        where: {
          at,
          ...(filter
            ? {
                OR: [
                  { client: contains },
                  { outcome: contains },
                  { tool: contains },
                  { kind: contains },
                ],
              }
            : {}),
        },
        orderBy: { at: 'desc' },
        take: 26,
        skip: page * 25,
      }),
      prisma.mcpEvent.groupBy({ by: ['outcome'], where, _count: true, _sum: { duration: true } }),
      prisma.mcpEvent.groupBy({
        by: ['tool'],
        where,
        _count: true,
        orderBy: { _count: { tool: 'desc' } },
        take: 6,
      }),
      prisma.mcpEvent.groupBy({
        by: ['client'],
        where,
        _count: true,
        orderBy: { _count: { client: 'desc' } },
        take: 5,
      }),
      prisma.mcpEvent.count({ where: { at, kind: 'auth' } }),
      prisma.$queryRaw<
        { bucket: number; calls: number }[]
      >`SELECT floor(extract(epoch FROM (at - ${since}::timestamp))/${days === 1 ? 3600 : 86400})::int AS bucket,count(*)::int AS calls FROM mcp_event WHERE at>=${since} AND kind='tool' GROUP BY 1`,
      prisma.mcpEvent.findMany({ orderBy: { at: 'desc' }, take: 5, where: { at } }),
    ])
  return {
    config,
    tokens,
    events,
    metrics,
    topTools,
    clients,
    denied,
    timeline,
    recent,
    since,
    days,
    proxy: Boolean(process.env.MCP_PROXY_SECRET),
  }
}
