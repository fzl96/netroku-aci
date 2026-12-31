import { prisma } from '@/lib/prisma'
import { acquire, allows, clientIP, digest, live } from '@/lib/mcp/security'
import { serve } from '@/lib/mcp/server'
import { settings } from '@/lib/mcp/service'

export async function POST(request: Request) {
  const config = await settings()
  if (!config.enabled) return new Response(null, { status: 404 })
  const origin = request.headers.get('origin')
  if (origin && origin !== process.env.BETTER_AUTH_URL?.replace(/\/$/, ''))
    return new Response(null, { status: 403 })
  const ip = clientIP(request.headers)
  const secret = /^Bearer (nr_[\w-]{43})$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  const token = secret
    ? await prisma.mcpToken.findUnique({ where: { digest: digest(secret) } })
    : null
  if (!token || !live(token) || !allows(token.networks, ip)) {
    await prisma.mcpEvent.create({
      data: {
        kind: 'auth',
        client: token?.name ?? 'Unknown',
        tokenId: token?.id,
        tool: 'authenticate',
        ip,
        duration: 0,
        outcome: 'denied',
      },
    })
    return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
  }
  const release = acquire(token)
  if (!release) {
    await prisma.mcpEvent.create({
      data: {
        kind: 'limit',
        client: token.name,
        tokenId: token.id,
        tool: 'request',
        ip,
        duration: 0,
        outcome: 'limited',
      },
    })
    return new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
  }
  try {
    await prisma.mcpToken.update({ where: { id: token.id }, data: { lastUsedAt: new Date() } })
    const response = await serve(request, { config, token, ip })
    response.headers.set('Cache-Control', 'private, no-store')
    return response
  } finally {
    release()
  }
}
