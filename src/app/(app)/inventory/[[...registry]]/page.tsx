import { notFound, redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { authorizeInventoryRead } from '@/lib/inventory/authorize'
import {
  sections,
  directories,
  type DirectoryView,
  type Section,
} from '@/lib/inventory/foundation/fields'
import { history, readiness, registry } from '@/lib/inventory/foundation/registry'
import { ServiceSummary } from '@/components/inventory/collection/summary'
import { SourcePanel } from '@/components/inventory/discovered/source-panel'
import { Workspace } from '@/components/inventory/foundation/workspace'

export const metadata = { title: 'Inventory' }
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ registry?: string[] }>
  searchParams: Promise<{ q?: string; filter?: string }>
}) {
  const actor = await authorizeInventoryRead()
  const { registry: parts = [] } = await params
  const path = parts[0] ?? 'overview'
  const view = Object.hasOwn(directories, path) ? (path as DirectoryView) : undefined
  const section = view ? directories[view].entity : (path as Section)
  const id = parts[1]
  const admin = actor.role === 'admin'
  if (!Object.hasOwn(sections, section) || parts.length > 2 || (section === 'migration' && !admin))
    notFound()
  if (id && (section === 'managed' || section === 'assets')) {
    const [merged] = await prisma.$queryRaw<
      { survivor: string }[]
    >`SELECT survivor FROM inventory.redirect WHERE entity=${section === 'assets' ? 'device' : 'managed'} AND old_id=${id}`
    if (merged) redirect('/inventory/' + section + '/' + merged.survivor)
  }
  const data = await registry(prisma)
  if (
    id &&
    (view ||
      section === 'overview' ||
      section === 'activity' ||
      section === 'migration' ||
      !data[section].some((a) => a.id === id))
  )
    notFound()
  const entity = section === 'assets' ? 'device' : section === 'sites' ? 'site' : section
  const changes =
    id || section === 'activity' || section === 'overview'
      ? await history(prisma, id ? entity : '', id ?? '')
      : null
  const plan = section === 'migration' ? await readiness(prisma, data) : null
  const search = await searchParams
  const q = typeof search.q === 'string' ? search.q : ''
  const filter = typeof search.filter === 'string' ? search.filter : ''
  return (
    <Workspace
      key={[path, id, q, filter].join('/')}
      {...{ section, view, id, data, admin, plan, changes, q, filter }}
      sourcePanel={
        id && section === 'assets' ? (
          <SourcePanel deviceId={id} />
        ) : id && section === 'managed' ? (
          <ServiceSummary id={id} />
        ) : null
      }
      user={actor.id}
    />
  )
}
