import { getSession } from '@/lib/auth'
import { AUTOMATION_NAV } from '@/lib/navigation'
import { notFound, redirect } from 'next/navigation'
import { HealthCheck, Workspace } from './workspace'
import { PMProjects } from './pm-projects'
import { BranchTemplates } from './branch-templates'

export async function AutomationShell({ feature }: { feature: string }) {
  const session = await getSession()
  if (session?.user.role !== 'admin') redirect('/dashboard')
  if (feature === 'health-legacy') redirect('/automation/health?platform=legacy')
  if (feature === 'health-aci') redirect('/automation/health?platform=aci')
  const item = AUTOMATION_NAV.items.find((item) => item.href === '/automation/' + feature)
  if (!item) notFound()
  if (feature === 'branch-template') return <BranchTemplates />
  if (feature === 'pm') return <PMProjects />
  if (feature === 'health') return <HealthCheck />
  return <Workspace key={feature} feature={feature} title={item.label} />
}
