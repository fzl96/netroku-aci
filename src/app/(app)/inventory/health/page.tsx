import { Reconciliation } from '@/components/inventory/reconciliation/shell'
export const metadata = { title: 'Inventory Health' }
export default function Page() {
  return <Reconciliation section="health" />
}
