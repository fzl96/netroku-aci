import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS } from '@/lib/ui-classes'
import { kinds, operational } from '@/lib/inventory/foundation/fields'
import { titles, services, type Policy } from '@/lib/inventory/collection/model'
import {
  usePlan,
  EditForm,
  Field,
  Select,
  Target,
  DeviceSelect,
  Records,
  value,
  pick,
} from './forms'

function Editor({ p }: { p?: Policy }) {
  const { data, device, service, review, go } = usePlan()
  const [scope, choose] = useState(
    p
      ? p.managed
        ? 'Device'
        : p.fleet
          ? 'Group'
          : 'Default'
      : device || !data.fleets.length
        ? 'Device'
        : 'Group',
  )
  const legacy = service === 'legacy'
  return (
    <EditForm
      title={(p ? 'Edit ' : 'New ') + titles[service] + ' policy'}
      submit={(f) => {
        const get = (k: string) => value(f, k)
        const [hour, min] = (get('time') || '00:00').split(':').map(Number)
        const change = {
          action: 'policy',
          id: p?.id ?? null,
          service,
          name: get('name'),
          managed: get('managed') || null,
          fleet: get('fleet') || null,
          priority: Number(get('priority')),
          enabled: f.has('enabled'),
          during_maintenance: f.has('during_maintenance'),
          credential: get('credential') || null,
          driver: get('driver') || null,
          mode: get('mode') || null,
          profile: get('profile') || null,
          hours: Number(get('hours') || 24),
          minute: hour * 60 + min,
          timezone: get('timezone') || 'Asia/Jakarta',
        }
        review({
          title: 'Save ' + change.name + '?',
          change,
          lines: [
            titles[service] +
              ' · ' +
              (pick(data.devices, change.managed) ||
                pick(data.fleets, change.fleet) ||
                'Service default') +
              ' · ' +
              (change.enabled ? 'Enabled' : 'Disabled'),
            'Changed settings can suspend enrolled devices until approved. Saving resets automatic enrollment for this policy.',
          ],
          done: () => go('Enrollment', change.managed ?? ''),
        })
      }}
    >
      <Field label="Name" name="name" maxLength={100} defaultValue={p?.name} />
      <Target scope={scope} setScope={choose} managed={p?.managed} fleet={p?.fleet} allowDefault />
      {scope === 'Group' && (
        <Field
          label="Priority · higher wins"
          name="priority"
          type="number"
          min={0}
          max={10000}
          defaultValue={p?.priority ?? 100}
        />
      )}
      {scope !== 'Default' && (
        <Select
          label="Credential profile"
          empty="Inherit"
          items={data.credentials.filter((c) => !c.restricted)}
          name="credential"
          defaultValue={p?.credential ?? ''}
        />
      )}
      {legacy ? (
        <>
          <Select
            label="Driver"
            items={['cisco_ios', 'cisco_xe', 'cisco_nxos']}
            defaultValue={p?.driver ?? 'cisco_xe'}
            name="driver"
          />
          <Select
            label="Collection mode"
            items={['monitor', 'endpoint', 'all']}
            name="mode"
            defaultValue={p?.mode ?? 'all'}
          />
          <p className="text-xs text-subtle">
            Shared Legacy interval · {data.interval} minutes.{' '}
            {data.scheduled ? 'Automatic collection enabled.' : 'Automatic collection is paused.'}
          </p>
        </>
      ) : (
        <>
          <Select
            label="Command profile"
            name="profile"
            items={data.profiles}
            defaultValue={
              p?.profile ?? (service === 'backup' ? 'iosxe-configuration' : 'iosxe-diagnostics')
            }
          />
          <Select
            label="Interval in hours"
            items={['1', '2', '3', '4', '6', '8', '12', '24']}
            name="hours"
            defaultValue={String(p?.hours ?? 24)}
          />
          <Field
            label="Start time"
            name="time"
            type="time"
            defaultValue={new Date((p?.minute ?? 0) * 60000).toISOString().slice(11, 16)}
          />
          <Field label="Time zone" name="timezone" defaultValue={p?.timezone ?? 'Asia/Jakarta'} />
        </>
      )}
      <label className="flex items-center gap-2">
        <input type="checkbox" name="enabled" defaultChecked={p?.enabled ?? true} /> Enable policy
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" name="during_maintenance" defaultChecked={p?.during_maintenance} />{' '}
        Continue when device status is Maintenance
      </label>
      <p className="text-xs text-subtle">Scheduled windows always suspend the selected services.</p>
    </EditForm>
  )
}
export function Policies() {
  const { data, rows, device, service, review } = usePlan()
  const items = data.policies.filter((p) => p.service === service)
  const [id, edit] = useState(items.find((p) => p.managed === device)?.id ?? '')
  return (
    <>
      <p className="text-subtle">
        Device policies take precedence, followed by the highest priority group and then the service
        default. Ties block enrollment.
      </p>
      {id && (
        <Button variant="outline" onClick={() => edit('')}>
          New policy
        </Button>
      )}
      <Editor key={id} p={items.find((p) => p.id === id)} />
      <Records
        entity="policy"
        empty="No policies for this service."
        edit={edit}
        items={items.map((p) => {
          const resolved = rows.filter((r) => r.policy === p.id && r.state !== 'Conflict')
          const eligible = resolved.filter((r) => r.ready && r.canAutomate)
          return {
            ...p,
            detail: [
              pick(data.devices, p.managed) || pick(data.fleets, p.fleet) || 'Default',
              p.fleet ? 'Priority ' + p.priority : '',
              p.enabled ? (p.automatic ? 'Automatic' : 'Approval required') : 'Disabled',
              resolved.length + ' devices',
            ]
              .filter(Boolean)
              .join(' · '),
            actions: p.fleet && p.enabled && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  review({
                    title:
                      (p.automatic ? 'Require approval for ' : 'Enable automatic enrollment for ') +
                      p.name +
                      '?',
                    change: { action: 'auto', id: p.id, enabled: !p.automatic },
                    lines: p.automatic
                      ? ['Existing approvals remain in place.']
                      : [
                          eligible.length +
                            ' ready now. Future eligible group members and changed settings will also be enrolled on a scheduler tick.',
                          ...eligible.map((r) => pick(data.devices, r.managed)!),
                        ],
                  })
                }
              >
                {p.automatic ? 'Require approval' : 'Auto-enroll'}
              </Button>
            ),
          }
        })}
      />
    </>
  )
}
export function Groups() {
  const { data, rows, review } = usePlan()
  const [id, edit] = useState('')
  const g = data.fleets.find((g) => g.id === id)
  const [dynamic, toggle] = useState(false)
  const select = (id: string) => {
    edit(id)
    toggle(!!data.fleets.find((g) => g.id === id)?.criteria)
  }
  const rules = g?.criteria
  const counts = new Map<string, number>()
  for (const r of rows)
    if (r.service === 'legacy') for (const id of r.groups) counts.set(id, (counts.get(id) ?? 0) + 1)
  return (
    <>
      {g && (
        <Button variant="outline" onClick={() => select('')}>
          New group
        </Button>
      )}
      <EditForm
        key={id}
        title={g ? 'Edit group' : 'New group'}
        submit={(f) => {
          const name = value(f, 'name')
          const criteria = dynamic
            ? Object.fromEntries([...f].filter(([k, v]) => v && k !== 'name'))
            : null
          review({
            title: 'Save ' + name + '?',
            change: {
              action: 'fleet',
              id: id || null,
              name,
              members: f.getAll('managed'),
              criteria,
            },
            lines: [
              dynamic
                ? 'Devices must match every selected rule.'
                : f.getAll('managed').length + ' selected devices.',
              'Automatic policies apply to newly eligible members.',
            ],
          })
        }}
      >
        <Field label="Name" name="name" defaultValue={g?.name} />
        <Select
          label="Membership"
          items={['Static', 'Dynamic']}
          value={dynamic ? 'Dynamic' : 'Static'}
          onChange={(e) => toggle(e.target.value === 'Dynamic')}
        />
        {dynamic ? (
          <>
            <Select
              label="Site"
              name="site"
              items={data.sites}
              empty="Any"
              defaultValue={rules?.site}
            />
            <Select
              label="Site type"
              name="classification"
              items={[...new Set(data.sites.map((s) => s.classification))]}
              empty="Any"
              defaultValue={rules?.classification}
            />
            <Select
              label="Device type"
              name="kind"
              items={kinds}
              empty="Any"
              defaultValue={rules?.kind}
            />
            <Select
              label="Zone"
              name="zone"
              items={data.zones}
              empty="Any"
              defaultValue={rules?.zone}
            />
            <Select
              label="Status"
              name="status"
              items={operational}
              empty="Any"
              defaultValue={rules?.status}
            />
            <Field
              label="Platform · exact match"
              name="platform"
              required={false}
              defaultValue={rules?.platform}
            />
            <p className="text-xs text-subtle">Set at least one rule. All rules must match.</p>
          </>
        ) : (
          <div className="col-span-full">
            <DeviceSelect multiple size={8} defaultValue={g?.members ?? []} />
          </div>
        )}
      </EditForm>
      <Records
        entity="fleet"
        edit={select}
        empty="No groups yet."
        items={data.fleets.map((g) => ({
          ...g,
          detail:
            (g.criteria ? 'Dynamic' : 'Static') + ' · ' + (counts.get(g.id) ?? 0) + ' devices',
        }))}
      />
    </>
  )
}
export function Credentials() {
  const { data, device, review, service } = usePlan()
  const [id, edit] = useState('')
  const c = data.credentials.find((c) => c.id === id)
  const [kind, setKind] = useState('password')
  const [managed, setDevice] = useState(device || data.devices[0]?.id || '')
  const [purpose, setPurpose] = useState<string>(service)
  const select = (id: string) => {
    edit(id)
    setKind(data.credentials.find((c) => c.id === id)?.kind ?? 'password')
  }
  const current = data.preferences.find((p) => p.managed === managed && p.service === purpose)
  return (
    <>
      {c && (
        <Button variant="outline" onClick={() => select('')}>
          New profile
        </Button>
      )}
      <EditForm
        key={id}
        title={c ? 'Replace credentials' : 'New credential profile'}
        submit={(f) =>
          review({
            title: 'Save ' + value(f, 'name') + '?',
            change: {
              action: 'credential',
              id: id || null,
              kind,
              enable: '',
              ...Object.fromEntries(f),
            },
            lines: [
              c
                ? 'This replaces the stored login. Dependent services must resolve the new revision.'
                : 'The profile is encrypted and its secret is never shown again.',
            ],
          })
        }
      >
        <Field name="name" label="Profile name" defaultValue={c?.name} maxLength={100} />
        <Select
          label="Method"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          items={[
            { id: 'password', name: 'SSH password' },
            { id: 'key', name: 'SSH private key' },
            { id: 'api', name: 'API login' },
          ]}
        />
        <Field name="username" label="Username" autoComplete="off" />
        {kind === 'key' ? (
          <label className="col-span-full grid gap-1 text-xs">
            Private key
            <textarea className={INPUT_CLS} name="secret" required spellCheck={false} />
          </label>
        ) : (
          <Field label="Password" name="secret" type="password" autoComplete="new-password" />
        )}
        {kind === 'password' && (
          <Field
            label="Enable secret · optional"
            name="enable"
            type="password"
            autoComplete="new-password"
            required={false}
          />
        )}
        <p className="text-xs text-subtle">
          Existing collectors use SSH passwords, including APIC snapshot downloads. Additional
          credential types are stored for future workers.
        </p>
      </EditForm>
      <EditForm
        title="Device credentials"
        submit={(f) =>
          review({
            title: 'Update ' + pick(data.devices, managed) + '?',
            change: {
              action: 'preference',
              managed,
              service: purpose,
              credential: value(f, 'credential') || null,
            },
            lines: [
              purpose +
                ' · ' +
                (pick(data.credentials, value(f, 'credential')) ?? 'Inherit from policy'),
            ],
          })
        }
      >
        <DeviceSelect
          value={managed}
          defaultValue={undefined}
          onChange={(e) => setDevice(e.target.value)}
        />
        <Select
          label="Purpose"
          items={['default', ...services]}
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
        />
        <Select
          key={managed + purpose}
          name="credential"
          label="Credential profile"
          items={data.credentials.filter((c) => !c.restricted || c.restricted === managed)}
          empty="Inherit"
          defaultValue={current?.credential ?? ''}
        />
      </EditForm>
      <Records
        entity="credential"
        edit={select}
        empty="No profiles yet."
        items={data.credentials.map((c) => ({
          ...c,
          detail: [
            c.kind,
            c.elevated ? 'Enable secret' : '',
            'Revision ' + c.revision,
            c.restricted ? 'Restricted to ' + pick(data.devices, c.restricted) : 'Shared',
          ]
            .filter(Boolean)
            .join(' · '),
        }))}
      />
    </>
  )
}
