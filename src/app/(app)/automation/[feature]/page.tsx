import { AutomationShell } from '@/components/automation/shell'

export default async function AutomationPage({ params }: { params: Promise<{ feature: string }> }) {
  const { feature } = await params
  return <AutomationShell feature={feature} />
}
