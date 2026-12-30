export function WarehouseSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading warehouse stock" className="space-y-4">
      <div className="h-28 animate-pulse rounded-2xl border border-border bg-card" />
      <div className="h-96 animate-pulse rounded-2xl border border-border bg-card" />
    </div>
  )
}
