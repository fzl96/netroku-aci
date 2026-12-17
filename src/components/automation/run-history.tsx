import { Button } from '@/components/ui/button'
import { IconRefresh } from '@tabler/icons-react'
import { SELECT_CLS } from '@/lib/ui-classes'
import { panel, timestamp, type Run } from './model'

type Props = {
  history: (Run & { action?: string })[]
  months: string[]
  month?: string
  zone: string
  selected?: string
  choose: (id: string) => void
  setMonth: (month: string) => void
  refresh: () => void
}

export function RunHistory({
  history,
  months,
  month,
  zone,
  selected,
  choose,
  setMonth,
  refresh,
}: Props) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold">Run history</h2>
        {!!months.length && (
          <select
            aria-label="History month"
            className={SELECT_CLS + ' sm:w-auto'}
            value={month}
            onChange={(e) => {
              setMonth(e.target.value)
            }}
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {new Date(m + '-01T12:00:00').toLocaleDateString('en-GB', {
                  month: 'long',
                  year: 'numeric',
                })}
              </option>
            ))}
          </select>
        )}
        <Button variant="outline" size="icon-sm" aria-label="Refresh history" onClick={refresh}>
          <IconRefresh />
        </Button>
      </div>
      {month && (
        <section key={month} className={panel + ' divide-y text-sm'}>
          {[1, 2, 3, 4].map((week) => {
            const runs = history.filter((r) => r.week === week)
            if (!runs.length) return null
            return (
              <details key={week} open={runs.some((r) => r.id === selected)}>
                <summary className="cursor-pointer px-4 py-3 font-medium">
                  Week {week}{' '}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    Days {(week - 1) * 7 + 1}–{week === 4 ? 'end' : week * 7} · {runs.length} runs
                  </span>
                </summary>
                <div className="max-h-52 overflow-auto border-t">
                  {runs.map((r) => (
                    <button
                      key={r.id}
                      aria-pressed={r.id === selected}
                      onClick={() => choose(r.id)}
                      className="flex w-full justify-between border-b px-6 py-2 text-xs hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-primary"
                    >
                      <span>
                        {timestamp(r.created, zone)}
                        {r.action &&
                          (r.action === 'report' ? ' · Word report' : ' · Evidence collection')}
                      </span>
                      <span className="capitalize">{r.status}</span>
                    </button>
                  ))}
                </div>
              </details>
            )
          })}
        </section>
      )}
    </>
  )
}
