import { requireSession } from '@/lib/auth'
import { BackupWorkspace } from './workspace'

export async function BackupsShell({
  searchParams,
}: {
  searchParams: Promise<{ owner?: string }>
}) {
  const [user, params] = await Promise.all([requireSession(), searchParams])
  return <BackupWorkspace admin={user.role === 'admin'} owner={params.owner} />
}
