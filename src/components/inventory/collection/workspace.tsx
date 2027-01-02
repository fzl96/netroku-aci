'use client'
import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { saveCollection } from '@/lib/inventory/collection/actions'
import { services, titles } from '@/lib/inventory/collection/model'
import { Context, Field, tabs, value, type Plan, type Review, type Tab } from './forms'
import { Enrollment } from './enrollment'
import { Policies, Groups, Credentials } from './policies'
import { Zones, Maintenance } from './operations'

export function Collection(props: Plan) {
  const [tab, select] = useState<Tab>('Enrollment')
  const [device, focus] = useState(props.device)
  const [service, choose] = useState(props.service)
  const [pending, start] = useTransition()
  const [request, review] = useState<(Review & { token: string }) | null>(null)
  const [error, fail] = useState('')
  const router = useRouter()
  const go = (next: Tab, id?: string) => {
    if (id !== undefined) focus(id)
    select(next)
  }
  const content = {
    Enrollment: <Enrollment />,
    Policies: <Policies />,
    Groups: <Groups />,
    Credentials: <Credentials />,
    'Zones & workers': <Zones />,
    Maintenance: <Maintenance />,
  }
  return (
    <Context.Provider
      value={{
        ...props,
        service,
        device,
        go,
        review: (r) => {
          fail('')
          review({ ...r, token: props.token })
        },
      }}
    >
      <div className="min-w-0 text-sm">
        <header className="flex h-16 items-center justify-between border-b px-4 md:px-8">
          <h1 className="font-serif text-[18px] font-semibold">Collection</h1>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => start(() => router.refresh())}
          >
            Refresh
          </Button>
        </header>
        <div className="space-y-5 px-4 pb-6 md:px-8">
          <nav aria-label="Collection settings" className="flex gap-6 overflow-x-auto border-b">
            {tabs.map((t) => (
              <button
                key={t}
                onClick={() => go(t)}
                aria-current={t === tab ? 'page' : undefined}
                className={
                  'cursor-pointer border-b-2 py-3 font-medium whitespace-nowrap ' +
                  (t === tab
                    ? 'border-primary text-primary'
                    : 'border-transparent text-subtle hover:text-foreground')
                }
              >
                {t}
              </button>
            ))}
          </nav>
          {(tab === 'Enrollment' || tab === 'Policies') && (
            <div className="flex flex-wrap items-center gap-1">
              {services.map((s) => (
                <Button
                  key={s}
                  variant={s === service ? 'secondary' : 'ghost'}
                  aria-pressed={s === service}
                  onClick={() => choose(s)}
                >
                  {titles[s]}
                </Button>
              ))}
            </div>
          )}
          <div key={props.token + tab + service + device} className="space-y-4">
            {content[tab]}
          </div>
        </div>
      </div>
      <Dialog
        open={!!request}
        onOpenChange={(v) => {
          if (!v && !pending) review(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{request?.title}</DialogTitle>
            <DialogDescription>
              Review the change and record why it is needed. Keep secrets out of the audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[30vh] space-y-2 overflow-y-auto text-sm break-words">
            {request?.lines?.map((l, i) => (
              <p key={i}>{l}</p>
            ))}
          </div>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              if (!request || pending) return
              start(async () => {
                try {
                  const result = await saveCollection({
                    token: request.token,
                    change: request.change,
                    reason: value(f, 'reason'),
                    ticket: value(f, 'ticket'),
                  })
                  if (!result.ok) {
                    fail(result.message)
                    return
                  }
                  toast.success('Collection updated')
                  review(null)
                  request.done?.()
                  router.refresh()
                } catch {
                  fail('Refresh to check whether the change was saved.')
                }
              })
            }}
          >
            <Field name="reason" label="Reason" maxLength={500} />
            <Field name="ticket" label="Ticket · optional" required={false} maxLength={128} />
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => review(null)}
              >
                Cancel
              </Button>
              <Button disabled={pending}>{pending ? 'Saving…' : 'Confirm change'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Context.Provider>
  )
}
