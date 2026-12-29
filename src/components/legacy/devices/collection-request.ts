export async function requestLegacyCollection<T>(action?: object): Promise<T> {
  const response = await fetch(
    '/api/legacy/collection',
    action
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(action),
        }
      : { cache: 'no-store' },
  )
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) {
    throw new Error(body?.error || 'Unable to reach legacy collection.')
  }
  return body as T
}
