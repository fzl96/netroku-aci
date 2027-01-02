export class ReviewError extends Error {}
export function ensure(value: unknown, message: string): asserts value {
  if (!value) throw new ReviewError(message)
}
export const stale = 'This preview has changed. Refresh and review the current records.'
