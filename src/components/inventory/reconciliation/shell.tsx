import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getReconciliation } from '@/lib/inventory/reconciliation/read'
import { Admin } from './admin'
import { Discovery, Health } from './discovery'

export function Tabs({ section }: { section: string }) {
  return (
    <nav className="flex flex-wrap gap-5 border-b text-sm">
      {[
        ['live', 'Collection links', '/inventory/discovered'],
        ['history', 'Historical backups', '/inventory/discovered?view=history'],
        ['hardware', 'Hardware sources', '/inventory/discovered?kind=ACI'],
        ['health', 'Inventory Health', '/inventory/health'],
      ].map(([key, title, href]) => (
        <Link
          key={key}
          aria-current={section === key ? 'page' : undefined}
          className={
            'border-b-2 py-3 ' +
            (section === key
              ? 'border-primary text-primary'
              : 'border-transparent text-subtle hover:text-foreground')
          }
          href={href}
        >
          {title}
        </Link>
      ))}
    </nav>
  )
}
export async function Reconciliation({
  section,
  q = '',
  initial = '',
  from,
  through,
}: {
  section: 'live' | 'history' | 'health' | 'review'
  q?: string
  initial?: string
  from?: string
  through?: string
}) {
  const result = await getReconciliation(section, { from, through })
  if (!result) notFound()
  const { admin } = result
  const title = {
    health: 'Inventory Health',
    review: 'Merges & replacements',
    live: 'Discovered devices',
    history: 'Discovered devices',
  }[section]
  return (
    <div className="min-w-0 text-sm">
      <header className="flex h-16 items-center justify-between border-b px-4 md:px-8">
        <h1 className="font-serif text-[18px] font-semibold">{title}</h1>
        {admin && section !== 'review' && (
          <Link className="text-primary hover:underline" href="/inventory/review">
            Merges &amp; replacements →
          </Link>
        )}
      </header>
      <div className="space-y-5 px-4 py-5 md:px-8">
        <Tabs section={section} />
        {result.section === 'review' ? (
          <Admin data={result.data} plans={result.plans} initial={initial} />
        ) : result.section === 'health' ? (
          <Health issues={result.issues} />
        ) : (
          <Discovery
            key={section + result.plan.token + q}
            plan={result.plan}
            history={section === 'history'}
            admin={admin}
            choices={result.choices}
            q={q}
          />
        )}
      </div>
    </div>
  )
}
