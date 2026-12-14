import * as XLSX from 'xlsx-js-style'
import { sortInterfaceRows } from './sort'
import type { InterfaceExportWeek, WeeklyInterfaceSample } from './weekly-export-query'

type WeeklyInterfaceRow = Pick<WeeklyInterfaceSample, 'node' | 'ifName' | 'description'> & {
  states: Map<number, Pick<WeeklyInterfaceSample, 'adminSt' | 'operSt'>>
}

function nodeSheetName(node: string, usedNames: Set<string>): string {
  const base = (node ? `Node ${node}` : 'Unknown node').replace(/[:\\/?*\[\]']/g, '-')
  let name = base.slice(0, 31)
  for (let index = 2; usedNames.has(name.toLowerCase()); index++) {
    const suffix = ` (${index})`
    name = base.slice(0, 31 - suffix.length) + suffix
  }
  usedNames.add(name.toLowerCase())
  return name
}

export function buildWeeklyInterfaceWorkbook(
  samples: WeeklyInterfaceSample[],
  weeks: InterfaceExportWeek[],
): ArrayBuffer {
  const interfaces = new Map<string, WeeklyInterfaceRow>()
  for (const { interfaceId, node, ifName, description, weekIndex, adminSt, operSt } of samples) {
    let row = interfaces.get(interfaceId)
    if (!row) {
      row = { node, ifName, description, states: new Map() }
      interfaces.set(interfaceId, row)
    }
    row.states.set(weekIndex, { adminSt, operSt })
  }

  const byNode = new Map<string, WeeklyInterfaceRow[]>()
  for (const row of sortInterfaceRows([...interfaces.values()])) {
    const rows = byNode.get(row.node) ?? []
    rows.push(row)
    byNode.set(row.node, rows)
  }

  const header = [
    'Interface',
    'Description',
    ...weeks.flatMap(({ start, end }, index) => {
      const range = `${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)} UTC`
      return [
        `Admin State (Week ${index + 1})\n${range}`,
        `Operation State (Week ${index + 1})\n${range}`,
      ]
    }),
  ]
  const workbook = XLSX.utils.book_new()
  const sheetNames = new Set<string>()
  for (const [node, rows] of byNode) {
    const sheet = XLSX.utils.aoa_to_sheet([
      header,
      ...rows.map(({ ifName, description, states }) => [
        ifName,
        description,
        ...weeks.flatMap((_, index) => {
          const state = states.get(index)
          return [state?.adminSt ?? '', state?.operSt ?? '']
        }),
      ]),
    ])
    sheet['!cols'] = header.map((_, index) => ({ wch: index === 0 ? 17 : 34 }))
    sheet['!rows'] = [{ hpt: 34 }]
    sheet['!autofilter'] = { ref: sheet['!ref']! }
    header.forEach((_, column) => {
      sheet[XLSX.utils.encode_cell({ r: 0, c: column })].s = {
        font: { bold: true },
        fill: { fgColor: { rgb: 'E2E8F0' } },
        alignment: { wrapText: true, vertical: 'center' },
      }
    })
    XLSX.utils.book_append_sheet(workbook, sheet, nodeSheetName(node, sheetNames))
  }

  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer
}
