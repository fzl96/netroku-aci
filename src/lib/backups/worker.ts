import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { batch, batchSize, closeRun, complete, register } from './ingest'
import { plan } from './admin'
import { expire, syncPending } from './lifecycle'
import { bounded, check, failure, id, safeHeaders } from './storage'

const health = z.strictObject({
  pending: z.int().nonnegative(),
  free: z.int().nonnegative(),
  blocked: z.int().nonnegative(),
  oldest: z.iso.datetime().nullable(),
})
export async function handleWorker(req: Request, path: string[]) {
  try {
    const secret = process.env.BACKUP_WORKER_TOKEN
    const token = Buffer.from(req.headers.get('authorization') ?? '')
    check(secret && secret.length >= 32, 'Worker not configured', 503)
    const expected = Buffer.from('Bearer ' + secret)
    check(token.length === expected.length && timingSafeEqual(expected, token), 'Unauthorized', 401)
    const [area, run, devices, device, action, part] = path
    if (area === 'plan' && path.length === 1 && req.method === 'GET')
      return Response.json({ schema: 1, schedules: await plan() }, { headers: safeHeaders })
    if (area === 'heartbeat' && path.length === 1 && req.method === 'POST') {
      const info = health.parse(JSON.parse((await bounded(req, 1024)).toString()))
      await prisma.$executeRaw`INSERT INTO backups.worker(seen,health) VALUES(now(),${JSON.stringify(info)}::jsonb) ON CONFLICT(id) DO UPDATE SET seen=now(),health=excluded.health`
      await expire()
      await syncPending()
      return Response.json({ ok: true }, { headers: safeHeaders })
    }
    check(area === 'runs' && id.safeParse(run).success, 'Unknown route', 404)
    let status: number
    if (path.length === 2 && req.method === 'PUT')
      status = await register(run, await bounded(req, 4 * batchSize))
    else if (path.length === 3 && devices === 'complete' && req.method === 'POST')
      status = await closeRun(run)
    else {
      check(devices === 'devices' && id.safeParse(device).success, 'Unknown route', 404)
      if (path.length === 5 && action === 'complete' && req.method === 'POST')
        status = await complete(run, device, JSON.parse((await bounded(req, 1024)).toString()))
      else {
        check(
          path.length === 6 && action === 'batches' && /^\d+$/.test(part) && req.method === 'PUT',
          'Unknown route',
          404,
        )
        status = await batch(run, device, Number(part), await bounded(req, batchSize))
      }
    }
    return Response.json({ ok: true }, { status, headers: safeHeaders })
  } catch (error) {
    return failure(error)
  }
}
