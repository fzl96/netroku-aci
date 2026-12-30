'use server'

import { changeStock, connectSource, disconnectSource, readLabel } from './mutation'
import { SourceError } from './source'

type Result<T> = { success: true; data: T } | { success: false; error: string }

async function attempt<T>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { success: true, data: await run() }
  } catch (error) {
    if (error instanceof SourceError) return { success: false, error: error.message }
    const forbidden = error instanceof Error && error.message === 'Forbidden'
    if (!forbidden)
      console.error('[warehouse] action failed', error instanceof Error ? error.name : '')
    return {
      success: false,
      error: forbidden
        ? 'Administrator access required.'
        : 'Could not finish. Refresh and try again.',
    }
  }
}

export async function connectWarehouse(url: unknown) {
  return attempt(() => connectSource(url))
}
export async function disconnectWarehouse() {
  return attempt(disconnectSource)
}
export async function changeWarehouse(change: unknown) {
  return attempt(() => changeStock(change))
}
export async function readWarehouseLabel(photo: unknown) {
  return attempt(() => readLabel(photo))
}
