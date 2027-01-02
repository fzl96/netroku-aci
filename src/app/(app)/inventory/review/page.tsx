import { Reconciliation } from '@/components/inventory/reconciliation/shell'
export const metadata = { title: 'Merges & replacements' }
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ managed?: string }>
}) {
  return <Reconciliation section="review" initial={(await searchParams).managed} />
}
