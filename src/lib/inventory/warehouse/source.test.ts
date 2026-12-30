import { afterEach, describe, expect, it, mock } from 'bun:test'

mock.module('server-only', () => ({}))
const { callSource } = await import('./source')

const access = {
  url: `https://script.google.com/macros/s/${'A'.repeat(40)}/exec`,
  token: 'secret-token',
}
const original = globalThis.fetch
afterEach(() => {
  globalThis.fetch = original
})
function answer(body: unknown, status = 200) {
  const fetch = mock(async (...call: [string, RequestInit]) =>
    call.length === 2 && typeof body === 'string'
      ? new Response(body, { status })
      : Response.json(body as object, { status }),
  )
  globalThis.fetch = fetch as unknown as typeof globalThis.fetch
  return fetch
}

describe('warehouse source', () => {
  it('sends the token in the body, never in the address', async () => {
    const fetch = answer({ ok: true })
    await callSource(access, 'api_act', ['undo', { batch: 'b1' }], 'admin')
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(access.url)
    expect(JSON.parse(String(init.body))).toEqual({
      app: 'netroku',
      token: 'secret-token',
      fn: 'api_act',
      args: ['undo', { batch: 'b1' }],
      who: 'admin',
    })
  })
  it('does not call another host', async () => {
    const fetch = answer({ ok: true })
    await expect(callSource({ ...access, url: 'http://127.0.0.1/' }, 'pair')).rejects.toThrow(
      'not valid',
    )
    expect(fetch).not.toHaveBeenCalled()
  })
  it('explains failures without repeating what the source sent', async () => {
    answer({ _fail: 'Token netroku ditolak', code: 401 })
    await expect(callSource(access, 'pair')).rejects.toThrow('did not accept this Netroku server')
    answer('<html>Sign in</html>')
    await expect(callSource(access, 'api_load')).rejects.toThrow('did not answer correctly')
    answer({ error: 'Pilih lokasi', code: 400 })
    await expect(callSource(access, 'api_act')).rejects.toThrow('Choose a location.')
  })
})
