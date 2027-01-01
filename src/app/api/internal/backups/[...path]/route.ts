import { handleWorker } from '@/lib/backups/worker'

async function route(req: Request, context: { params: Promise<{ path: string[] }> }) {
  return handleWorker(req, (await context.params).path)
}
export { route as GET, route as POST, route as PUT }
