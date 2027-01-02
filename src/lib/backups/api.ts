import { migrationStatus } from './migration'
import { inventoryMatches, updateMatches } from './matching'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import { administration, manage } from './admin'
import { compare, download, history, output, overview, results, search } from './read'
import { bounded, check, failure, id, safeHeaders } from './storage'

type Actor = { id: string; role?: string | null }
async function dispatch(req: Request, path: string[], admin: boolean, audit: { target: string }) {
  const [area, key, action] = path
  if (area === 'admin') check(admin, 'Administrator access required', 403)
  if (req.method === 'GET') {
    const params = new URL(req.url).searchParams
    if (area === 'admin' && key === 'migration' && path.length === 2) return migrationStatus()
    if (area === 'admin' && key === 'matching' && path.length === 2) return inventoryMatches()
    if (area === 'overview' && path.length === 1) return overview()
    if (area === 'runs' && path.length === 1)
      return history(
        id.nullable().parse(params.get('device')),
        z.coerce
          .number()
          .int()
          .nonnegative()
          .parse(params.get('offset') ?? 0),
        id.nullable().parse(params.get('managed')),
      )
    if (area === 'admin' && path.length === 1) return administration()
    if (area === 'devices' && path.length === 3 && action === 'latest')
      return results(id.parse(key), true)
    if (area === 'captures' && path.length === 2) return results(id.parse(key), false)
    if (area === 'captures' && path.length === 3 && action === 'download')
      return download(id.parse(key), admin)
    if (area === 'captures' && path.length === 4 && action === 'output')
      return output({ capture: id.parse(key), ordinal: Number(path[3]) })
  } else if (req.method === 'POST') {
    check(
      req.headers.get('x-netroku-action') === 'backups' &&
        req.headers.get('content-type')?.startsWith('application/json'),
    )
    const body = JSON.parse((await bounded(req, 1024 * 1024)).toString())
    const refs =
      area === 'compare'
        ? [body?.left?.capture, body?.right?.capture]
        : area === 'admin'
          ? [body?.id, body?.capture, body?.schedule, body?.category]
          : [body?.device]
    audit.target = refs.filter((v) => id.safeParse(v).success).join(',')
    if (area === 'admin' && key === 'matching' && path.length === 2) {
      const result = await updateMatches(body)
      audit.target =
        body.action === 'bulk'
          ? `Linked ${result.updated} archives`
          : `${body.id} → ${body.owner ?? 'unlinked'}`
      return result
    }
    if (area === 'admin' && path.length === 2) return manage(key, body)
    if (area === 'search' && path.length === 1) return search(body)
    if (area === 'compare' && path.length === 1) return compare(body)
  }
  check(false, 'Unknown operation', 404)
}

export async function handleReader(req: Request, path: string[], actor: Actor | null) {
  const [area, key, action] = path
  const operation = [req.method, area === 'admin' ? key : area, action]
    .filter(Boolean)
    .join('/')
    .slice(0, 100)
  const audit = {
    target: ['devices', 'captures'].includes(area) && id.safeParse(key).success ? key : '',
  }
  let response: Response
  try {
    check(actor, 'Sign in required', 401)
    const data = await dispatch(req, path, actor.role === 'admin', audit)
    if (data && typeof data === 'object' && 'id' in data) audit.target = String(data.id)
    response = data instanceof Response ? data : Response.json(data, { headers: safeHeaders })
  } catch (error) {
    response = failure(error)
  }
  await prisma.$executeRaw`INSERT INTO backups.audit(actor,action,target,outcome) VALUES(${actor?.id ?? 'anonymous'},${operation},${audit.target},${response.status})`
  return response
}
