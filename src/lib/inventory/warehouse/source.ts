import 'server-only'

import { SOURCE_URL, translate } from './change'

/** A failure whose message is safe to show. */
export class SourceError extends Error {
  constructor(
    message: string,
    readonly rejected = false,
  ) {
    super(message)
    this.name = 'SourceError'
  }
}

export type SourceAccess = { url: string; token: string }

/** One call to the Apps Script web app. It answers through a redirect to Google's content host. */
export async function callSource(
  { url, token }: SourceAccess,
  fn: 'pair' | 'unpair' | 'api_load' | 'api_act' | 'api_ocr',
  args: unknown[] = [],
  who = '',
): Promise<Record<string, unknown>> {
  if (!SOURCE_URL.test(url)) throw new SourceError('The stock source address is not valid.')
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app: 'netroku', token, fn, args, who }),
      cache: 'no-store',
      signal: AbortSignal.timeout(fn === 'api_load' ? 45_000 : 90_000),
    })
  } catch {
    throw new SourceError('The stock source did not answer. Check the connection to Google.')
  }
  const body = await response.json().catch(() => null)
  if (!response.ok || !body || typeof body !== 'object')
    throw new SourceError(
      'The stock source did not answer correctly. Check its address and that anyone can access the web app.',
    )
  if (body.code === 401 && body._fail)
    throw new SourceError(
      'The stock source did not accept this Netroku server. Remove its old connection in the source, then connect again.',
      true,
    )
  if (body._fail) throw new SourceError('The stock source could not finish the request.')
  if (body.error) throw new SourceError(translate(String(body.error)))
  return body
}
