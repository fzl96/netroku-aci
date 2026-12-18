import { createHmac } from 'node:crypto'
import { getSession } from '@/lib/auth'

async function proxy(request: Request) {
  const session = await getSession()
  if (session?.user.role !== 'admin')
    return Response.json({ error: 'Administrator access required.' }, { status: 403 })
  const post = request.method === 'POST'
  const query = new URL(request.url).searchParams
  const binary =
    query.get('feature') === 'pm' &&
    (query.has('photo') || query.has('template') || query.has('chunk'))
  const limit = (binary ? 32 : 8) * 1024 * 1024
  const type = binary ? 'application/octet-stream' : 'application/json'
  if (
    post &&
    (request.headers.get('x-netroku-action') !== 'automation' ||
      !request.headers.get('content-type')?.startsWith(type))
  )
    return Response.json({ error: 'Invalid request.' }, { status: 400 })
  const key = process.env.ENCRYPTION_KEY
  if (!key || !/^[a-f\d]{64}$/i.test(key))
    return Response.json(
      { error: 'Configure ENCRYPTION_KEY on the app and worker.' },
      { status: 503 },
    )
  if (post && Number(request.headers.get('content-length')) > limit)
    return Response.json({ error: 'Upload exceeds the file size limit.' }, { status: 413 })
  try {
    const url = new URL('/work', process.env.AUTOMATION_URL || 'http://127.0.0.1:8091')
    url.search = new URL(request.url).search
    const token = createHmac('sha256', Buffer.from(key, 'hex'))
      .update('netroku-automation:http')
      .digest('hex')
    const response = await fetch(url, {
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': type,
        'X-Actor': session.user.id,
        'X-Actor-Name': encodeURIComponent(session.user.username ?? session.user.name),
      },
      method: request.method,
      body: post ? await request.arrayBuffer() : undefined,
      cache: 'no-store',
      redirect: 'error',
      signal: request.signal,
    })
    const headers = new Headers({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    for (const name of ['content-type', 'content-disposition']) {
      const value = response.headers.get(name)
      if (value) headers.set(name, value)
    }
    if (response.status === 401)
      return Response.json(
        { error: 'Check that the worker and app share ENCRYPTION_KEY.' },
        { status: 503 },
      )
    return new Response(response.body, { status: response.status, headers })
  } catch {
    return Response.json(
      { error: 'Automation worker unavailable. Check the automation service and AUTOMATION_URL.' },
      { status: 503 },
    )
  }
}

export { proxy as GET, proxy as POST }
