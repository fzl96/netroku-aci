interface SortableInterfaceRow {
  node: string
  ifName: string
}

export type InterfaceSortKey =
  'rxErrors' | 'txErrors' | 'rxCrcErrors' | 'rxAlignErrors' | 'rxBytes' | 'txBytes'

export type InterfaceSortDirection = 'asc' | 'desc'
export type InterfaceSortMode = 'delta' | 'current'

/** Sort keys available in the table, including the CRC view's window total. */
export type TableSortKey = InterfaceSortKey | 'crcWindowTotal'

export interface InterfaceSort {
  key: InterfaceSortKey
  direction: InterfaceSortDirection
  mode: InterfaceSortMode
}

export const INTERFACE_SORT_KEYS: InterfaceSortKey[] = [
  'rxErrors',
  'txErrors',
  'rxCrcErrors',
  'rxAlignErrors',
  'rxBytes',
  'txBytes',
]

type InterfaceSampleCounters = Partial<
  Record<
    | InterfaceSortKey
    | 'dRxErrors'
    | 'dTxErrors'
    | 'dRxCrcErrors'
    | 'dRxAlignErrors'
    | 'dRxBytes'
    | 'dTxBytes',
    bigint | null
  >
>

interface SortableInterfaceCounterRow extends SortableInterfaceRow {
  samples?: InterfaceSampleCounters[]
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
})

const DELTA_FIELD_BY_KEY: Record<InterfaceSortKey, keyof InterfaceSampleCounters> = {
  rxErrors: 'dRxErrors',
  txErrors: 'dTxErrors',
  rxCrcErrors: 'dRxCrcErrors',
  rxAlignErrors: 'dRxAlignErrors',
  rxBytes: 'dRxBytes',
  txBytes: 'dTxBytes',
}

export function parseInterfaceSortParams(params: {
  sort?: string
  dir?: string
  mode?: string
}): InterfaceSort | null {
  if (!INTERFACE_SORT_KEYS.includes(params.sort as InterfaceSortKey)) return null

  return {
    key: params.sort as InterfaceSortKey,
    direction: params.dir === 'asc' ? 'asc' : 'desc',
    mode: params.mode === 'current' ? 'current' : 'delta',
  }
}

function naturalInterfaceOrder(a: SortableInterfaceRow, b: SortableInterfaceRow): number {
  const nodeOrder = NATURAL_COLLATOR.compare(a.node, b.node)
  if (nodeOrder !== 0) return nodeOrder
  return NATURAL_COLLATOR.compare(a.ifName, b.ifName)
}

export function interfaceCounterSortField(sort: InterfaceSort) {
  const key = INTERFACE_SORT_KEYS.find((key) => key === sort.key)
  if (!key) throw new Error('Unsupported interface counter sort')
  return sort.mode === 'delta' ? DELTA_FIELD_BY_KEY[key] : key
}

export function sortInterfaceRows<T extends SortableInterfaceCounterRow>(
  rows: T[],
  sort?: InterfaceSort,
): T[] {
  if (!sort) return [...rows].sort(naturalInterfaceOrder)

  const field = interfaceCounterSortField(sort)
  return [...rows].sort((a, b) => {
    const aValue = a.samples?.[0]?.[field] ?? null
    const bValue = b.samples?.[0]?.[field] ?? null

    if (aValue === null && bValue !== null) return 1
    if (aValue !== null && bValue === null) return -1
    if (aValue !== null && bValue !== null && aValue !== bValue) {
      const order = aValue > bValue ? 1 : -1
      return sort.direction === 'asc' ? order : -order
    }

    return naturalInterfaceOrder(a, b)
  })
}
