import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { titles } from '@/lib/inventory/collection/model'
import type { Decision } from '@/lib/inventory/collection/resolve'
import { usePlan, Field, Select, pick } from './forms'

export function Enrollment() {
  const { data, rows, device, service, go, review } = usePlan()
  const [query, search] = useState('')
  const [status, filter] = useState('')
  const [page, turn] = useState(0)
  const devices = new Map(data.devices.map((d) => [d.id, d]))
  const credentials = new Map(data.credentials.map((p) => [p.id, p.name]))
  const policies = new Map(data.policies.map((p) => [p.id, p]))
  const all = rows.filter((r) => r.service === service && (!device || r.managed === device))
  const matches = all.filter((r) => {
    const d = devices.get(r.managed)!
    return (
      (!status || r.state === status) &&
      [
        d.name,
        d.ip,
        pick(data.sites, d.site),
        pick(data.zones, d.zone),
        policies.get(r.policy ?? '')?.name,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
  })
  const ready = matches.filter((r) => r.ready).slice(0, 2000)
  const imports = matches
    .filter((r) => r.existing && service !== 'diagnostics' && r.via !== 'Service override')
    .slice(0, 500)
  const title = titles[service]
  function approve(batch: Decision[]) {
    const existing = batch.filter((r) => r.existing).length
    review({
      title: 'Approve ' + batch.length + ' for ' + title + '?',
      change: { action: 'enroll', service, ids: batch.map((r) => r.managed) },
      lines: [
        ...(existing
          ? [
              existing +
                ' existing targets will use Inventory settings. Adoption takes over independent schedules on backup targets.',
            ]
          : []),
        ...batch.map((r) => {
          const d = devices.get(r.managed)!
          return [
            d.name,
            d.ip,
            policies.get(r.policy!)?.name,
            credentials.get(r.credential!),
            r.workers.join(', '),
          ].join(' · ')
        }),
      ],
    })
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h2 className="font-semibold">
            {matches.length} managed devices ·{' '}
            {matches.filter((r) => r.state === 'Enrolled').length} enrolled
          </h2>
          <p className="text-xs text-subtle">
            {service === 'legacy' ? (
              <>
                Legacy interval · {data.interval} minutes ·{' '}
                <Link href="/legacy/devices" className="underline">
                  {data.scheduled ? 'Schedule enabled' : 'Automatic collection paused'}
                </Link>
              </>
            ) : (
              'Each policy uses its own backup worker schedule. Adopting a live target replaces all its independent schedules.'
            )}
          </p>
        </div>
        {device && (
          <Button variant="outline" onClick={() => go('Enrollment', '')}>
            Show all devices
          </Button>
        )}
        {imports.length > 1 && (
          <Button
            variant="outline"
            onClick={() =>
              review({
                title: 'Import ' + imports.length + ' ' + title + ' logins?',
                change: { action: 'importMany', service, ids: imports.map((r) => r.managed) },
                lines: [
                  'Each login remains restricted to its original device. No targets are enrolled by this import.',
                  ...imports.map((r) => devices.get(r.managed)!.name),
                ],
              })
            }
          >
            Import logins ({imports.length})
          </Button>
        )}
        <Button variant="outline" onClick={() => go('Policies')}>
          Set up policy
        </Button>
        <Button disabled={!ready.length} onClick={() => approve(ready)}>
          Approve ready ({ready.length})
        </Button>
      </div>
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_13rem]">
        <Field
          type="search"
          label="Search devices"
          placeholder="Hostname, address, site, zone or policy"
          value={query}
          onChange={(e) => {
            search(e.target.value)
            turn(0)
          }}
          required={false}
        />
        <Select
          label="Status"
          items={[...new Set(all.map((r) => r.state))].sort()}
          empty="All statuses"
          value={status}
          onChange={(e) => {
            filter(e.target.value)
            turn(0)
          }}
        />
      </div>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full text-left text-sm [&_td]:px-3 [&_td]:py-3 [&_th]:p-3">
          <thead className="bg-muted text-xs text-subtle">
            <tr>
              {['Device', 'Policy & scope', 'Credential', 'Worker', 'Status', 'Actions'].map(
                (h) => (
                  <th key={h}>{h}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody className="divide-y">
            {matches.slice(page * 40, page * 40 + 40).map((r) => {
              const d = devices.get(r.managed)!,
                p = policies.get(r.policy ?? '')
              const action = { managed: d.id, service }
              return (
                <tr key={d.id} className="align-top hover:bg-muted/30">
                  <td>
                    <Link
                      className="font-medium hover:underline"
                      href={'/inventory/managed/' + d.id}
                    >
                      {d.name}
                    </Link>
                    <p className="text-xs text-subtle">
                      {d.ip ?? 'No IP'} · {pick(data.zones, d.zone)}
                    </p>
                    <p className="text-xs text-subtle">{pick(data.sites, d.site)}</p>
                  </td>
                  <td>
                    <button
                      className="cursor-pointer text-left text-primary hover:underline"
                      onClick={() => go('Policies', d.id)}
                    >
                      {p?.name ?? 'Set policy'}
                    </button>
                    {p && (
                      <p className="text-xs text-subtle">
                        {p.managed
                          ? 'Device'
                          : p.fleet
                            ? pick(data.fleets, p.fleet) + ' · ' + p.priority
                            : 'Default'}
                        <br />
                        {service === 'legacy'
                          ? [p.driver, p.mode].join(' · ')
                          : pick(data.profiles, p.profile) + ' · ' + p.hours + ' h'}
                      </p>
                    )}
                  </td>
                  <td>
                    <button
                      className="cursor-pointer text-left text-primary hover:underline"
                      onClick={() => go('Credentials', d.id)}
                    >
                      {credentials.get(r.credential ?? '') ?? 'Assign'}
                    </button>
                    <p className="text-xs text-subtle">{r.via}</p>
                  </td>
                  <td>{r.workers.join(', ') || '—'}</td>
                  <td>
                    <strong
                      className={
                        r.issue
                          ? 'text-destructive'
                          : r.state === 'Enrolled'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : ''
                      }
                    >
                      {r.state}
                    </strong>
                    <p className="max-w-52 text-xs text-subtle">
                      {r.issue ??
                        (r.existing
                          ? r.active
                            ? 'Independently enabled'
                            : 'Independent target'
                          : r.maintenance
                            ? 'In maintenance'
                            : r.paused
                              ? 'Paused'
                              : '')}
                    </p>
                  </td>
                  <td>
                    <div className="flex max-w-44 flex-wrap gap-1">
                      {r.ready && (
                        <Button size="sm" onClick={() => approve([r])}>
                          Approve
                        </Button>
                      )}
                      {r.bound && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            review({
                              title:
                                (r.paused ? 'Resume ' : 'Pause ') + title + ' for ' + d.name + '?',
                              change: { ...action, action: 'pause', paused: !r.paused },
                            })
                          }
                        >
                          {r.paused ? 'Resume' : 'Pause'}
                        </Button>
                      )}
                      {r.paused && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            review({
                              title: 'Release ' + d.name + ' from ' + title + '?',
                              lines: [
                                'Remove enrollment and retain the linked target and its history.',
                              ],
                              change: { ...action, action: 'release' },
                            })
                          }
                        >
                          Release
                        </Button>
                      )}
                      {r.existing && service !== 'diagnostics' && r.via !== 'Service override' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            review({
                              title: 'Import ' + d.name + ' credentials?',
                              lines: [
                                'Create an encrypted ' +
                                  title +
                                  ' override restricted to this device.',
                              ],
                              change: { action: 'import', ...action },
                            })
                          }
                        >
                          Import login
                        </Button>
                      )}
                      {!r.bound && !r.ready && (
                        <Button size="sm" variant="outline" onClick={() => go('Policies', d.id)}>
                          Configure
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!matches.length && (
          <p className="p-6 text-center text-subtle">
            {!data.devices.length ? (
              <Link href="/inventory/managed" className="underline">
                Register a managed device first
              </Link>
            ) : (
              'No devices match these filters.'
            )}
          </p>
        )}
      </div>
      {matches.length > 40 && (
        <div className="flex items-center justify-end gap-3">
          <Button variant="outline" disabled={!page} onClick={() => turn(page - 1)}>
            Previous
          </Button>
          {page + 1} / {Math.ceil(matches.length / 40)}
          <Button
            variant="outline"
            disabled={(page + 1) * 40 >= matches.length}
            onClick={() => turn(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </>
  )
}
