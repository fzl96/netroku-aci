import { handleImport } from '@/lib/backups/migration'
import { handleWorker } from '@/lib/backups/worker'

async function route(req: Request, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params
  if (path.length === 2 && path[0] === 'import') return handleImport(req, path[1])
  return handleWorker(req, path)
}
export { route as GET, route as POST, route as PUT }
