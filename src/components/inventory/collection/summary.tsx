import Link from 'next/link'
import { deviceServices } from '@/lib/inventory/collection/read'
import { titles } from '@/lib/inventory/collection/model'

export async function ServiceSummary({ id }: { id: string }) {
  const { admin, rows } = await deviceServices(id)
  if (!rows.length) return null
  return (
    <section className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Collection</h2>
        {admin && (
          <Link
            className="text-sm font-medium text-primary hover:underline"
            href={'/inventory/collection?device=' + encodeURIComponent(id)}
          >
            Manage collection →
          </Link>
        )}
      </div>
      {rows.map((r) => (
        <div
          key={r.service}
          className="grid grid-cols-2 gap-2 border-t pt-2 text-sm md:grid-cols-4"
        >
          <strong>{titles[r.service]}</strong>
          <span>{r.state}</span>
          <span>{r.policy ?? 'No policy'}</span>
          <span className="text-subtle">
            {r.policy ? [r.frequency, ...r.workers].filter(Boolean).join(' · ') : ''}
          </span>
        </div>
      ))}
    </section>
  )
}
