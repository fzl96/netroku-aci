import { expect, test } from 'bun:test'
import { acquire, allows, clientIP, digest, issue, live, validNetwork } from './security'
import { schemas, configSchema } from './catalog'
test('only live secrets and verified addresses pass', () => {
  const secret = issue()
  expect(secret).not.toBe(issue())
  expect(digest(secret)).not.toContain(secret)
  expect(live({ expiresAt: new Date(0), revokedAt: null })).toBe(false)
  expect(live({ expiresAt: null, revokedAt: new Date() })).toBe(false)
  expect(
    clientIP(new Headers({ 'x-netroku-ip': '192.0.2.5', 'x-forwarded-for': '192.0.2.5' })),
  ).toBeNull()
  expect(validNetwork('invalid')).toBe(false)
  expect(allows(['192.0.2.0/24'], null)).toBe(false)
  expect(allows(['192.0.2.0/24'], '::ffff:192.0.2.5')).toBe(true)
  expect(allows(['2001:db8::/32'], '2001:db8::2')).toBe(true)
  expect(allows(['192.0.2.1'], '192.0.2.10')).toBe(false)
})
test('limits concurrent requests separately from the rolling window', () => {
  const token = { id: 'test', rpm: 2, concurrency: 1 }
  const release = acquire(token, 100)
  expect(acquire(token, 200)).toBeNull()
  release!()
  acquire(token, 300)!()
  expect(acquire(token, 400)).toBeNull()
  expect(acquire(token, 60100)).toBeFunction()
})
test('strict schemas reject unknown fields, excessive limits and invalid defaults', () => {
  const search = schemas.search_endpoints
  expect(
    search.safeParse({ filters: { and: [{ field: 'managementIp', operator: 'eq', value: 'x' }] } })
      .success,
  ).toBe(false)
  expect(search.safeParse({ limit: 51 }).success).toBe(false)
  expect(
    configSchema.safeParse({
      rpm: 60,
      concurrency: 5,
      enabled: true,
      retention: 90,
      timeout: 10,
      pageSize: 20,
      maxPage: 10,
    }).success,
  ).toBe(false)
})
