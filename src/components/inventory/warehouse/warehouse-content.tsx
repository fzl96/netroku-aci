import { IconPlugConnectedX } from '@tabler/icons-react'
import { LegacyEmptyState } from '@/components/legacy/legacy-empty-state'
import { Button } from '@/components/ui/button'
import { buildWarehouseUrl, type WarehouseParams } from '@/lib/inventory/warehouse/params'
import type { WarehouseResult } from '@/lib/inventory/warehouse/query'
import { ConnectSource, DisconnectSource } from './source-connection'
import { StockManager } from './stock-manager'

export async function WarehouseContent({
  paramsPromise,
  resultPromise,
}: {
  paramsPromise: Promise<WarehouseParams>
  resultPromise: Promise<WarehouseResult>
}) {
  const [params, result] = await Promise.all([paramsPromise, resultPromise])
  if (result.kind === 'not-connected')
    return result.admin ? (
      <ConnectSource />
    ) : (
      <LegacyEmptyState
        icon={<IconPlugConnectedX size={24} />}
        title="Stock source not connected"
        description="An administrator can connect it on this page."
      />
    )
  if (result.kind === 'unavailable')
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card px-4 py-5 shadow-sm"
      >
        <div className="mr-auto">
          <p className="text-sm font-medium">Could not read the stock source</p>
          <p className="mt-1 text-xs text-subtle">
            Check that this server can reach Google and that the web app is still deployed.
          </p>
        </div>
        <Button asChild size="sm" variant="outline">
          <a href={buildWarehouseUrl(params)}>Try again</a>
        </Button>
        {result.admin && <DisconnectSource />}
      </div>
    )
  return (
    <StockManager
      stock={result.stock}
      readAt={result.readAt}
      admin={result.admin}
      initial={params}
    />
  )
}
