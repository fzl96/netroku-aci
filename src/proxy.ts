import { NextRequest, NextResponse } from 'next/server'
import { headers } from 'next/headers'
import { auth } from '@/lib/auth'

const AUTH_PAGES = ['/signin']
// Machine routes authenticate with their own bearer tokens.
const PUBLIC_PREFIXES = ['/docs', '/api/ingest/legacy', '/api/internal/backups']
// Docs are public, and their Cmd/Ctrl+K search calls /api/search — keep it reachable without a session.
const PUBLIC_PAGES = ['/api/mcp', '/', '/api/search', '/api/internal/legacy-collection']

export function shouldRedirectUnauthenticated(session: unknown, pathname: string) {
  const isAuthPage = AUTH_PAGES.includes(pathname)
  const isPublicPage =
    PUBLIC_PAGES.includes(pathname) ||
    PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix + '/'))

  return !session && !isAuthPage && !isPublicPage
}

export async function proxy(request: NextRequest) {
  const session = await auth.api.getSession({
    headers: await headers(),
  })

  const { pathname } = request.nextUrl
  const isAuthPage = AUTH_PAGES.includes(pathname)

  if (shouldRedirectUnauthenticated(session, pathname)) {
    return NextResponse.redirect(new URL('/signin', request.url))
  }

  if (session && isAuthPage) {
    return NextResponse.redirect(new URL('/dashboard', request.url))
  }

  if (session && pathname === '/') {
    return NextResponse.redirect(new URL('/dashboard', request.url))
  }

  return NextResponse.next()
}

export const config = {
  // The import handler authenticates its own bearer token and bounds the body.
  // Proxy buffering truncates large compressed batches before they reach it.
  matcher: [
    '/((?!api/auth|api/cron|api/internal/backups/import/files$|_next/static|_next/image|favicon.ico|.*\\..*).*)',
  ],
}
