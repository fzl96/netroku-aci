'use client'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { Registry } from '@/lib/inventory/foundation/registry'
import type { replacements } from '@/lib/inventory/reconciliation/query'
import type { previewMerge, Pair } from '@/lib/inventory/reconciliation/merge'
import { reviewMerge } from '@/lib/inventory/reconciliation/actions'
import { Review, input, select } from './review'

type Plans = Awaited<ReturnType<typeof replacements>>
const card = 'space-y-4 rounded-xl border bg-card p-5'
function Merge({ data }: { data: Registry }) {
  const [pair, set] = useState<Pair>({ entity: 'device', old: '', keep: '' })
  const [plan, show] = useState<Awaited<ReturnType<typeof previewMerge>>>()
  const [pending, start] = useTransition()
  const reset = (p: Pair) => {
    set(p)
    show(undefined)
  }
  const items = pair.entity === 'device' ? data.assets : data.managed
  return (
    <section className={card}>
      <h2 className="font-semibold">Merge duplicate records</h2>
      <p className="text-subtle">
        The surviving record keeps its details. Missing identifiers and open assignments transfer
        where compatible. Old links redirect to the survivor.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label>
          Type
          <select
            className={select + ' block'}
            disabled={pending}
            value={pair.entity}
            onChange={(e) => reset({ entity: e.target.value as Pair['entity'], old: '', keep: '' })}
          >
            <option value="device">Physical asset</option>
            <option value="managed">Managed device</option>
          </select>
        </label>
        {(['old', 'keep'] as const).map((k) => (
          <label key={k}>
            {k === 'old' ? 'Duplicate' : 'Survivor'}
            <select
              className={select + ' block'}
              value={pair[k]}
              disabled={pending}
              onChange={(e) => reset({ ...pair, [k]: e.target.value })}
            >
              <option value="">Choose record</option>
              {items.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ·{' '}
                  {'number' in a ? a.number + ' · ' + (a.serial || 'No serial') : a.ip || a.id}
                </option>
              ))}
            </select>
          </label>
        ))}
        <Button
          variant="outline"
          disabled={pending || !pair.old || !pair.keep || pair.old === pair.keep}
          onClick={() =>
            start(async () => {
              const r = await reviewMerge(pair)
              if (r.ok) show(r.plan)
              else toast.error(r.message)
            })
          }
        >
          Preview merge
        </Button>
      </div>
      {plan && (
        <>
          <p>
            {plan.refs.assignments} assignments · {plan.refs.targets} target links ·{' '}
            {plan.refs.captures} historical captures · {plan.refs.sources} hardware sources ·{' '}
            {plan.refs.configs} configurations
          </p>
          <div className="overflow-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Duplicate</th>
                  <th>Survivor</th>
                </tr>
              </thead>
              <tbody>
                {plan.differences.map((d) => (
                  <tr className="border-t" key={d.field}>
                    <td className="py-2">{d.field}</td>
                    <td>{d.old}</td>
                    <td>{d.keep}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {plan.blockers.map((b) => (
            <p className="text-destructive" key={b}>
              {b}
            </p>
          ))}
          <Review
            title="Merge records"
            change={{ action: 'merge', pair, token: plan.token }}
            description="Retire the duplicate, move compatible links and preserve both histories. This cannot be undone in the app."
            disabled={!!plan.blockers.length}
            onDone={() => reset({ ...pair, old: '', keep: '' })}
          />
        </>
      )}
    </section>
  )
}
function Approved({ row, data }: { row: Plans[number]; data: Registry }) {
  const [serial, set] = useState(''),
    [member, number] = useState('')
  const name = data.managed.find((m) => m.id === row.managed)?.name
  return (
    <div className="space-y-3 border-t pt-4">
      <strong>
        {name} · member {row.member} · {data.assets.find((a) => a.id === row.outgoing)?.serial} →{' '}
        {row.expected}
      </strong>
      <p className="text-subtle">
        {row.starts} to {row.expires} · outgoing hardware → {row.disposition}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label>
          Observed serial
          <input
            className={input + ' block'}
            value={serial}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <label>
          Observed member
          <input
            type="number"
            min={1}
            max={32}
            className={input + ' block w-28'}
            value={member}
            onChange={(e) => number(e.target.value)}
          />
        </label>
        <Review
          title="Confirm installation"
          description="Use an independently verified member and serial. The new assignment starts now and inherits the old placement."
          disabled={!serial || !member}
          change={{ action: 'complete', serial, id: row.id, member: Number(member) }}
        />
        <Review
          title="Cancel approval"
          description={'Release the spare reserved for ' + name + '.'}
          change={{ action: 'cancel', id: row.id }}
        />
      </div>
    </div>
  )
}
export function Admin({ data, plans, initial }: { data: Registry; plans: Plans; initial: string }) {
  const [managed, choose] = useState(initial),
    [outgoing, remove] = useState(''),
    [incoming, install] = useState('')
  const [starts, begin] = useState(''),
    [expires, end] = useState(''),
    [disposition, status] = useState('FAULTY')
  const current = data.managed.find((m) => m.id === managed)
  const spare = data.assets.find((a) => a.id === incoming)
  const from = data.assets.find((a) => a.id === outgoing)
  const valid = starts && expires && new Date(starts) < new Date(expires)
  return (
    <div className="space-y-5">
      <section className={card}>
        <h2 className="font-semibold">Hardware replacement</h2>
        <p className="max-w-3xl text-subtle">
          Reserve a serialized spare for an installation window in your local time. Legacy can
          confirm a standalone swap when its primary source reports the expected serial. Stack
          members require individual confirmation.
        </p>
        <div className="flex flex-wrap gap-4">
          <label>
            Managed device
            <select
              className={select + ' block'}
              value={managed}
              onChange={(e) => {
                choose(e.target.value)
                remove('')
              }}
            >
              <option value="">Choose device</option>
              {data.managed
                .filter((m) => m.members.length)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {m.ip || m.id}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Outgoing hardware
            <select
              className={select + ' block'}
              value={outgoing}
              onChange={(e) => remove(e.target.value)}
            >
              <option value="">Choose member</option>
              {current?.members.map((m) => {
                const a = data.assets.find((a) => a.id === m.asset)
                return (
                  <option key={m.asset} value={m.asset}>
                    {m.member} · {a?.number} · {a?.serial || a?.name}
                  </option>
                )
              })}
            </select>
          </label>
          <label>
            Spare
            <select
              className={select + ' block'}
              value={incoming}
              onChange={(e) => install(e.target.value)}
            >
              <option value="">Choose spare</option>
              {data.assets
                .filter(
                  (a) =>
                    a.serial &&
                    !a.managed &&
                    !a.rack &&
                    !a.source &&
                    !a.stack &&
                    ['IN_STOCK', 'SPARE', 'STAGING'].includes(a.status) &&
                    !plans.some((p) => p.incoming === a.id),
                )
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.number} · {a.model} · {a.serial}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Outgoing status
            <select
              className={select + ' block'}
              value={disposition}
              onChange={(e) => status(e.target.value)}
            >
              {['FAULTY', 'RMA', 'RETIRED', 'SPARE'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            Start
            <input
              className={input + ' block'}
              type="datetime-local"
              value={starts}
              onChange={(e) => begin(e.target.value)}
            />
          </label>
          <label>
            End
            <input
              className={input + ' block'}
              type="datetime-local"
              value={expires}
              onChange={(e) => end(e.target.value)}
            />
          </label>
        </div>
        <Review
          title="Approve replacement"
          description={
            current?.name +
            ' · ' +
            from?.number +
            ' → ' +
            spare?.number +
            ' · ' +
            spare?.serial +
            '. Outgoing status will be ' +
            disposition +
            '.'
          }
          disabled={!valid || !from || !spare}
          change={{
            action: 'approve',
            managed,
            outgoing,
            incoming,
            disposition,
            starts: valid ? new Date(starts).toISOString() : '',
            expires: valid ? new Date(expires).toISOString() : '',
          }}
          onDone={() => {
            install('')
            remove('')
          }}
        />
        {plans.map((p) => (
          <Approved key={p.id} row={p} data={data} />
        ))}
      </section>
      <Merge data={data} />
    </div>
  )
}
