import { z } from 'zod'
import {
  DEFAULT_INTERFACE_EXPORT_WEEKS,
  MAX_INTERFACE_EXPORT_WEEKS,
} from '@/lib/interface-health/export-options'
import {
  buildCurrentInterfaceCsv,
  buildInterfaceSamplesCsv,
  interfaceExportFilename,
} from '@/lib/interface-health/export'
import { CRC_WINDOW_SORT_KEY, parseInterfaceHealthPageParams } from '@/lib/interface-health/params'
import {
  getCurrentInterfaceExport,
  getInterfaceExport,
  getWeeklyInterfaceExport,
  InterfaceReadError,
} from '@/lib/interface-health/query'
import { INTERFACE_SORT_KEYS } from '@/lib/interface-health/sort'
import { buildWeeklyInterfaceWorkbook } from '@/lib/interface-health/weekly-export'
import { interfaceExportWeeks } from '@/lib/interface-health/weekly-export-query'

const hostSchema = z.object({
  apicHostId: z.string().min(1),
  node: z.array(z.string()).optional(),
})
const filteredExportSchema = hostSchema.extend({ query: z.string().optional() })
const exportSchema = z.union([
  filteredExportSchema.extend({
    scope: z.literal('current'),
    view: z.enum(['all', 'crc', 'state-changed']).optional(),
    window: z.enum(['7d', '30d']).optional(),
    mode: z.enum(['current', 'delta']).optional(),
    sort: z.enum([...INTERFACE_SORT_KEYS, CRC_WINDOW_SORT_KEY]).optional(),
    dir: z.enum(['asc', 'desc']).optional(),
  }),
  filteredExportSchema.extend({
    scope: z.literal('weekly'),
    weeks: z.int().min(1).max(MAX_INTERFACE_EXPORT_WEEKS).default(DEFAULT_INTERFACE_EXPORT_WEEKS),
  }),
  hostSchema.extend({
    scope: z.undefined().optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  }),
])

function attachment(data: string | ArrayBuffer, filename: string, contentType: string) {
  return new Response(data, {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  })
}

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Invalid request body' }, { status: 400 })
  }

  const parsed = exportSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json({ error: 'Invalid export request' }, { status: 400 })
  }

  const { data } = parsed
  const now = new Date()
  try {
    if (data.scope === 'current') {
      const params = {
        ...parseInterfaceHealthPageParams({ ...data, apic: data.apicHostId, node: undefined }),
        nodes: data.node ?? [],
      }
      const result = await getCurrentInterfaceExport(params)
      if (!result) return Response.json({ error: 'Host not found' }, { status: 404 })
      return attachment(
        buildCurrentInterfaceCsv(result.rows, params),
        `${interfaceExportFilename(result.hostName, now)}-current.csv`,
        'text/csv; charset=utf-8',
      )
    }

    if (data.scope === 'weekly') {
      const weeks = interfaceExportWeeks(data.weeks, now)
      const result = await getWeeklyInterfaceExport(
        { hostId: data.apicHostId, nodes: data.node ?? [], query: data.query ?? '' },
        weeks,
      )
      if (!result) return Response.json({ error: 'Host not found' }, { status: 404 })
      if (result.samples.length === 0) {
        return Response.json(
          { error: 'No interface samples in the selected weeks' },
          { status: 422 },
        )
      }
      return attachment(
        buildWeeklyInterfaceWorkbook(result.samples, weeks),
        `${interfaceExportFilename(result.hostName, now)}-${data.weeks}-weeks.xlsx`,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      )
    }

    const result = await getInterfaceExport({
      hostId: data.apicHostId,
      from: data.from ? new Date(data.from) : null,
      to: data.to ? new Date(data.to) : null,
      nodes: data.node ?? [],
    })
    if (!result) return Response.json({ error: 'Host not found' }, { status: 404 })
    if (result.samples.length === 0) {
      return Response.json({ error: 'No samples available for export' }, { status: 422 })
    }
    return attachment(
      buildInterfaceSamplesCsv(result.samples),
      `${interfaceExportFilename(result.hostName, now)}.csv`,
      'text/csv; charset=utf-8',
    )
  } catch (error) {
    if (error instanceof InterfaceReadError) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }
    throw error
  }
}
