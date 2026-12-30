export const STOCK_VIEWS = {
  rack: 'Rack',
  table: 'Table',
  out: 'Taken out',
  history: 'History',
} as const
export type StockView = keyof typeof STOCK_VIEWS

export type WarehouseParams = { view: StockView; query: string }

type RawParam = string | string[] | undefined

function first(value: RawParam): string {
  return (Array.isArray(value) ? value[0] : value)?.trim().slice(0, 200) ?? ''
}

export function parseWarehouseParams(input: {
  view?: RawParam
  query?: RawParam
}): WarehouseParams {
  const view = first(input.view)
  return {
    view: Object.hasOwn(STOCK_VIEWS, view) ? (view as StockView) : 'rack',
    query: first(input.query),
  }
}

export function buildWarehouseUrl({ view, query }: Partial<WarehouseParams>): string {
  const search = new URLSearchParams()
  if (view && view !== 'rack') search.set('view', view)
  if (query) search.set('query', query)
  const value = search.toString()
  return `/inventory/warehouse${value ? `?${value}` : ''}`
}
