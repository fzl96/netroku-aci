import { BackupsShell } from '@/components/backups/backups-shell'

export const metadata = {
  title: 'Backups',
  description: 'Device configurations, command history and comparisons.',
}

export default function Page({ searchParams }: { searchParams: Promise<{ owner?: string }> }) {
  return <BackupsShell searchParams={searchParams} />
}
