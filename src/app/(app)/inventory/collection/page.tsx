import { collectionData } from '@/lib/inventory/collection/read'
import { Collection } from '@/components/inventory/collection/workspace'
import { services } from '@/lib/inventory/collection/model'
export const metadata = { title: 'Collection · Inventory' }
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ device?: string; service?: string }>
}) {
  const { device, service } = await searchParams
  const plan = await collectionData()
  return (
    <Collection
      {...plan}
      device={plan.data.devices.find((d) => d.id === device)?.id ?? ''}
      service={services.find((s) => s === service) ?? 'legacy'}
    />
  )
}
