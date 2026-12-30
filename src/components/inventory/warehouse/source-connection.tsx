'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { IconPlugConnected, IconPlugConnectedX } from '@tabler/icons-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { connectWarehouse, disconnectWarehouse } from '@/lib/inventory/warehouse/actions'
import { INPUT_CLS, LABEL_CLS } from '@/lib/ui-classes'

export function ConnectSource() {
  const router = useRouter()
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const url = new FormData(event.currentTarget).get('url')
    setError('')
    start(async () => {
      const result = await connectWarehouse(url)
      if (!result.success) return setError(result.error)
      toast.success('Stock source connected')
      router.refresh()
    })
  }
  return (
    <form
      onSubmit={submit}
      className="max-w-2xl space-y-4 rounded-2xl border border-border bg-card p-5 shadow-sm"
    >
      <div>
        <h2 className="text-sm font-semibold">Connect the stock source</h2>
        <p className="mt-1 text-xs text-pretty text-subtle">
          Paste the web app URL of the inventory Apps Script once. Netroku creates its own access
          token. Changes made here are saved in the same Google Sheet.
        </p>
      </div>
      <div>
        <label htmlFor="source-url" className={LABEL_CLS}>
          Web app URL
        </label>
        <input
          id="source-url"
          name="url"
          type="url"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="https://script.google.com/macros/s/…/exec"
          aria-invalid={error ? true : undefined}
          aria-describedby="source-error"
          className={INPUT_CLS}
        />
        <p id="source-error" role="alert" className="mt-1.5 text-xs text-destructive">
          {error}
        </p>
      </div>
      <Button disabled={busy}>
        <IconPlugConnected />
        {busy ? 'Connecting…' : 'Connect'}
      </Button>
    </form>
  )
}

export function DisconnectSource() {
  const router = useRouter()
  const [busy, start] = useTransition()
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="ghost" disabled={busy}>
          <IconPlugConnectedX />
          {busy ? 'Disconnecting…' : 'Disconnect'}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect the stock source?</AlertDialogTitle>
          <AlertDialogDescription>
            Nobody can see the stock in Netroku until an administrator connects it again. The Google
            Sheet keeps all its data.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() =>
              start(async () => {
                const result = await disconnectWarehouse()
                if (!result.success) toast.error(result.error)
                else if (result.data) toast.success('Stock source disconnected')
                else
                  toast.warning(
                    'Disconnected here, but the source did not answer. Run lepasNetroku in its Apps Script before you connect again.',
                    { duration: 15_000 },
                  )
                router.refresh()
              })
            }
          >
            Disconnect
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
