import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { services, titles } from '@/lib/inventory/collection/model'
import { reviewMove } from '@/lib/inventory/collection/actions'
import {
  usePlan,
  EditForm,
  Field,
  Select,
  DeviceSelect,
  Target,
  Records,
  value,
  pick,
} from './forms'

export function Zones() {
  const { data, device, token, review } = usePlan()
  const [id, edit] = useState('')
  const worker = data.workers.find((w) => w.id === id)
  const [managed, choose] = useState(device || data.devices[0]?.id || '')
  const d = data.devices.find((d) => d.id === managed)
  return (
    <>
      <EditForm
        title="New network zone"
        submit={(f) =>
          review({
            title: 'Add zone ' + value(f, 'name') + '?',
            change: { action: 'zone', name: value(f, 'name') },
          })
        }
      >
        <Field name="name" label="Zone name" />
        <p className="text-xs text-subtle">{data.zones.map((z) => z.name).join(' · ')}</p>
      </EditForm>
      {d && (
        <EditForm
          title="Move device or change address"
          label="Preview move"
          submit={async (f) => {
            const change = { action: 'move', managed, zone: value(f, 'zone'), ip: value(f, 'ip') }
            const result = await reviewMove(token, change)
            if (!result.ok) {
              toast.error(result.message)
              return
            }
            review({ title: result.heading, lines: result.lines, change })
          }}
        >
          <DeviceSelect
            value={managed}
            defaultValue={undefined}
            onChange={(e) => choose(e.target.value)}
          />
          <Select
            key={managed}
            label="Destination zone"
            name="zone"
            defaultValue={d.zone}
            items={data.zones}
          />
          <Field key={managed + 'ip'} label="Management IP" defaultValue={d.ip ?? ''} name="ip" />
        </EditForm>
      )}
      {worker && (
        <Button variant="outline" onClick={() => edit('')}>
          New worker
        </Button>
      )}
      <EditForm
        key={id}
        title={worker ? 'Edit worker' : 'Register worker'}
        submit={(f) =>
          review({
            title: 'Save ' + value(f, 'name') + '?',
            change: {
              action: 'worker',
              id: id || null,
              name: value(f, 'name'),
              enabled: f.has('enabled'),
              zones: f.getAll('zones'),
            },
            lines: [
              'Only the existing collectors execute jobs in Default. New worker registrations are staged for the shared engine.',
            ],
          })
        }
      >
        <Field label="Worker name" name="name" defaultValue={worker?.name} />
        <Select
          name="zones"
          label="Assigned zones"
          multiple
          size={4}
          items={id === 'local' ? data.zones.filter((z) => z.id === 'default') : data.zones}
          defaultValue={worker?.zones ?? []}
        />
        <label className="flex items-center gap-2">
          <input type="checkbox" name="enabled" defaultChecked={worker?.enabled ?? true} /> Enabled
        </label>
        <p className="col-span-full text-xs text-subtle">
          Existing collectors serve Default only. Additional workers are registered for future use.
        </p>
      </EditForm>
      <Records
        entity="worker"
        edit={edit}
        items={data.workers.map((w) => ({
          ...w,
          detail: [
            w.enabled ? 'Enabled' : 'Disabled',
            w.id === 'local' ? 'Current collectors' : 'Registration only',
            ...w.zones.map((z) => pick(data.zones, z)),
          ].join(' · '),
        }))}
        empty="No workers registered."
      />
    </>
  )
}
export function Maintenance() {
  const { data, review, service } = usePlan()
  const [scope, choose] = useState('Device')
  return (
    <>
      <p className="text-subtle">
        Times use your local time zone. Windows suspend new work. Jobs already claimed can finish.
      </p>
      <EditForm
        title="Schedule maintenance"
        submit={(f) => {
          const managed = value(f, 'managed') || null,
            fleet = value(f, 'fleet') || null
          const starts = new Date(value(f, 'starts')),
            ends = new Date(value(f, 'ends'))
          const selected = f.getAll('services')
          if (!selected.length) {
            toast.error('Choose at least one service.')
            return
          }
          review({
            title:
              'Suspend collection for ' +
              (pick(data.devices, managed) || pick(data.fleets, fleet)) +
              '?',
            change: {
              action: 'maintenance',
              managed,
              fleet,
              starts: starts.toISOString(),
              ends: ends.toISOString(),
              services: selected,
            },
            lines: [selected.join(', '), starts.toLocaleString() + ' – ' + ends.toLocaleString()],
          })
        }}
      >
        <Target scope={scope} setScope={choose} />
        <Field type="datetime-local" label="Start" name="starts" />
        <Field type="datetime-local" label="End" name="ends" />
        <fieldset className="col-span-full flex flex-wrap gap-4">
          <legend className="mb-1 text-xs">Suspend services</legend>
          {services.map((s) => (
            <label className="flex items-center gap-2" key={s}>
              <input type="checkbox" name="services" defaultChecked={s === service} value={s} />
              {titles[s]}
            </label>
          ))}
        </fieldset>
      </EditForm>
      <Records
        entity="maintenance"
        empty="No active or upcoming windows."
        items={data.windows.map((w) => ({
          id: w.id,
          name: pick(data.devices, w.managed) ?? pick(data.fleets, w.fleet) ?? 'Unavailable device',
          detail:
            w.services.join(', ') +
            ' · ' +
            new Date(w.starts).toLocaleString() +
            ' – ' +
            new Date(w.ends).toLocaleString(),
        }))}
      />
    </>
  )
}
