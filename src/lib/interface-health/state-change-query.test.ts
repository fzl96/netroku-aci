import { describe, expect, it } from 'bun:test'
import { buildStateChangedInterfaceIdsQuery } from './state-change-query'

describe('state change SQL query', () => {
  it('includes a pre-window baseline and window comparison', () => {
    const windowStart = new Date('2026-07-10T00:00:00Z')
    const query = buildStateChangedInterfaceIdsQuery('host-1', windowStart)
    const text = query.strings.join('?')

    expect(text).toContain('JOIN LATERAL')
    expect(text).toContain('LAG(')
    expect(text).toContain('"previousSampledAt"')
    expect(query.values).toContain('host-1')
    expect(query.values).toContain(windowStart)
  })
})
