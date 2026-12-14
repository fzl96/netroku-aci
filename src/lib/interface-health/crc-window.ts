export interface RawCrcInterfaceSample {
  interfaceId: string
  dRxCrcErrors: bigint | null
}

/**
 * Sum strictly-positive CRC deltas per interface across the provided window
 * samples. Null / non-positive deltas (e.g. counter resets) contribute 0, so
 * an interface only appears in the map if it gained at least one CRC error.
 */
export function sumCrcByInterface(samples: RawCrcInterfaceSample[]): Map<string, bigint> {
  const totals = new Map<string, bigint>()
  for (const s of samples) {
    if (s.dRxCrcErrors === null || s.dRxCrcErrors <= BigInt(0)) continue
    const current = totals.get(s.interfaceId) ?? BigInt(0)
    totals.set(s.interfaceId, current + s.dRxCrcErrors)
  }
  return totals
}
