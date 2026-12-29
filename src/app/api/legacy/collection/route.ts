import { z } from 'zod'
import { getSession } from '@/lib/auth'
import { invalidateLegacyDeviceReads } from '@/lib/legacy/devices/mutation'
import {
  MAX_ARP_FILES,
  MAX_INTERVAL_MINUTES,
  MAX_UPLOAD_BYTES,
  MIN_INTERVAL_MINUTES,
} from '@/lib/legacy/collection/contract'
import { CollectionInputError, parseArpFiles, parseDeviceCsv } from '@/lib/legacy/collection/inputs'
import {
  previewDevices,
  readCollectionStatus,
  requestCollection,
  saveArp,
  saveCollectionSchedule,
  saveDevices,
  setDeviceCollection,
} from '@/lib/legacy/collection/store'

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('devices'), apply: z.boolean(), csv: z.string() }),
  z.object({
    action: z.literal('arp'),
    apply: z.boolean(),
    files: z
      .array(z.object({ name: z.string().min(1).max(255), text: z.string() }))
      .min(1)
      .max(MAX_ARP_FILES),
  }),
  z.object({
    action: z.literal('schedule'),
    enabled: z.boolean(),
    intervalMinutes: z.number().int().min(MIN_INTERVAL_MINUTES).max(MAX_INTERVAL_MINUTES),
  }),
  z.object({
    action: z.literal('device'),
    deviceId: z.string().min(1).max(100),
    enabled: z.boolean(),
  }),
  z.object({ action: z.literal('run') }),
])

async function readBody(request: Request) {
  if (!request.body || !request.headers.get('content-type')?.startsWith('application/json')) {
    throw new CollectionInputError('Send a JSON collection request.')
  }
  if (Number(request.headers.get('content-length')) > MAX_UPLOAD_BYTES) {
    throw new CollectionInputError('Collection uploads must be 8 MB or smaller.')
  }
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_UPLOAD_BYTES) {
        await reader.cancel()
        throw new CollectionInputError('Collection uploads must be 8 MB or smaller.')
      }
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return JSON.parse(chunks.join('')) as unknown
  } finally {
    reader.releaseLock()
  }
}

async function isAdmin() {
  return (await getSession())?.user.role === 'admin'
}

export async function GET() {
  if (!(await isAdmin())) return Response.json({ error: 'Forbidden' }, { status: 403 })
  return Response.json(await readCollectionStatus(), { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: Request) {
  if (!(await isAdmin()) || request.headers.get('sec-fetch-site') === 'cross-site') {
    return Response.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const parsed = actionSchema.safeParse(await readBody(request))
    if (!parsed.success) throw new CollectionInputError('Invalid collection request.')
    const action = parsed.data
    switch (action.action) {
      case 'devices': {
        const devices = parseDeviceCsv(action.csv)
        if (!action.apply) return Response.json(await previewDevices(devices))
        await saveDevices(devices)
        invalidateLegacyDeviceReads()
        break
      }
      case 'arp': {
        const arp = parseArpFiles(action.files)
        if (!action.apply) return Response.json(arp.preview)
        await saveArp(arp)
        break
      }
      case 'schedule':
        await saveCollectionSchedule(action.enabled, action.intervalMinutes)
        break
      case 'device':
        await setDeviceCollection(action.deviceId, action.enabled)
        invalidateLegacyDeviceReads()
        break
      case 'run':
        await requestCollection()
        break
    }
    return Response.json(await readCollectionStatus())
  } catch (error) {
    if (error instanceof CollectionInputError || error instanceof SyntaxError) {
      return Response.json(
        {
          error: error instanceof CollectionInputError ? error.message : 'Invalid JSON request.',
        },
        { status: 400 },
      )
    }
    // Database exceptions may include submitted values. Log a fixed message.
    console.error('[legacy-collection] admin request failed')
    return Response.json({ error: 'Unable to update legacy collection.' }, { status: 500 })
  }
}
