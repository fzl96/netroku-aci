import { getSession } from '@/lib/auth'
import { handleReader } from '@/lib/backups/api'

async function route(req: Request, context: { params: Promise<{ path: string[] }> }) {
  const session = await getSession()
  return handleReader(req, (await context.params).path, session?.user ?? null)
}
export { route as GET, route as POST }
