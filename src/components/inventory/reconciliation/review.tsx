'use client'
import { useState, useTransition, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { applyReview } from '@/lib/inventory/reconciliation/actions'

export const link = 'font-medium text-primary hover:underline'
export const select = SELECT_CLS + ' max-w-sm'
export const input = INPUT_CLS + ' max-w-sm'
export function Review({
  title,
  description,
  children,
  change,
  disabled = false,
  onDone,
}: {
  title: string
  description: string
  children?: ReactNode
  change: unknown
  disabled?: boolean
  onDone?: () => void
}) {
  const [open, toggle] = useState(false)
  const [pending, start] = useTransition()
  const [error, fail] = useState('')
  const router = useRouter()
  return (
    <>
      <Button
        size="sm"
        disabled={disabled || pending}
        onClick={() => {
          fail('')
          toggle(true)
        }}
      >
        {title}
      </Button>
      <Dialog open={open} onOpenChange={toggle}>
        <DialogContent>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
          {children}
          <form
            className="space-y-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              start(async () => {
                const result = await applyReview({
                  change,
                  reason: f.get('reason'),
                  ticket: f.get('ticket'),
                })
                if (!result.ok) {
                  fail(result.message)
                  return
                }
                toast.success('Saved · ' + result.count + ' records')
                toggle(false)
                onDone?.()
                router.refresh()
              })
            }}
          >
            <label className="block">
              Reason
              <input className={INPUT_CLS} name="reason" required maxLength={500} />
            </label>
            <label className="block">
              Ticket (optional)
              <input className={INPUT_CLS} name="ticket" maxLength={128} />
            </label>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" type="button" onClick={() => toggle(false)}>
                Cancel
              </Button>
              <Button disabled={pending}>{pending ? 'Saving…' : 'Confirm'}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
