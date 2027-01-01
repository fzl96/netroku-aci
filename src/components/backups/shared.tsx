'use client'

import { useState, useEffect, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { DENSE_TABLE_HEAD_CLS, TABLE_SCROLL_CLS } from '@/lib/ui-classes'

export const date = (value: string | null) =>
  value
    ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : '—'
export const size = (bytes: number) =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1048576
      ? (bytes / 1024).toFixed(1) + ' KB'
      : (bytes / 1048576).toFixed(1) + ' MB'
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/api/backups/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Netroku-Action': 'backups', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
    cache: 'no-store',
  })
  if (res.redirected) throw Error('Sign in again to view backups.')
  const data = await res.json()
  if (!res.ok) throw Error(data.error || 'Request failed')
  return data
}
export function Load<T>({
  path,
  children,
  body,
}: {
  path: string
  children: (data: T) => ReactNode
  body?: unknown
}) {
  const [state, set] = useState<{ data?: T; error?: string; key: string }>()
  const [retry, again] = useState(0)
  const encoded = JSON.stringify(body)
  const key = path + encoded + retry
  useEffect(() => {
    const ctrl = new AbortController()
    api<T>(path, encoded ? JSON.parse(encoded) : undefined, ctrl.signal)
      .then((data) => set({ data, key }))
      .catch((e) => {
        if (!ctrl.signal.aborted) set({ error: e.message, key })
      })
    return () => ctrl.abort()
  }, [encoded, key, path])
  if (state?.key !== key)
    return (
      <p role="status" className="py-8 text-subtle">
        Loading backups…
      </p>
    )
  if (state.error)
    return (
      <div role="alert">
        {state.error}{' '}
        <Button size="sm" variant="outline" onClick={() => again(retry + 1)}>
          Retry
        </Button>
      </div>
    )
  return children(state.data!)
}
export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className={TABLE_SCROLL_CLS + ' rounded-xl border border-border bg-card'}>
      <table className="w-full text-left text-xs whitespace-nowrap">
        <thead>
          <tr>
            {head.map((h) => (
              <th className={DENSE_TABLE_HEAD_CLS} key={h}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border [&_td]:px-4 [&_td]:py-3 [&_tr:hover]:bg-muted/50">
          {children}
        </tbody>
      </table>
    </div>
  )
}
export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border px-6 py-14 text-center">
      <h2 className="font-serif text-lg font-semibold">{title}</h2>
      <div className="mx-auto mt-2 max-w-md text-sm text-subtle">{children}</div>
    </div>
  )
}
export function Status({ value }: { value: string | null }) {
  return (
    <span className="inline-flex items-center gap-2 capitalize">
      <span
        className={
          'size-1.5 rounded-full ' +
          (value === 'success'
            ? 'bg-emerald-600'
            : value === 'partial'
              ? 'bg-amber-500'
              : value
                ? 'bg-destructive'
                : 'bg-faint')
        }
      />
      {value ?? 'Never collected'}
    </span>
  )
}
