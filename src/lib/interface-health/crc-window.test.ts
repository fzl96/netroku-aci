import { describe, expect, it } from 'bun:test'
import { sumCrcByInterface } from './crc-window'

describe('sumCrcByInterface', () => {
  it('sums positive dRxCrcErrors per interface', () => {
    const totals = sumCrcByInterface([
      { interfaceId: 'a', dRxCrcErrors: BigInt(5) },
      { interfaceId: 'a', dRxCrcErrors: BigInt(3) },
      { interfaceId: 'b', dRxCrcErrors: BigInt(12) },
    ])
    expect(totals.get('a')).toBe(BigInt(8))
    expect(totals.get('b')).toBe(BigInt(12))
  })

  it('skips null and non-positive deltas (reset contributes 0)', () => {
    const totals = sumCrcByInterface([
      { interfaceId: 'a', dRxCrcErrors: BigInt(4) },
      { interfaceId: 'a', dRxCrcErrors: null },
      { interfaceId: 'a', dRxCrcErrors: BigInt(-9) },
      { interfaceId: 'a', dRxCrcErrors: BigInt(0) },
    ])
    expect(totals.get('a')).toBe(BigInt(4))
  })

  it('omits interfaces with no positive samples', () => {
    const totals = sumCrcByInterface([{ interfaceId: 'a', dRxCrcErrors: null }])
    expect(totals.has('a')).toBe(false)
  })

  it('handles empty input', () => {
    expect(sumCrcByInterface([]).size).toBe(0)
  })
})
