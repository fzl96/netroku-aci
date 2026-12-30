import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { INPUT_CLS, SELECT_CLS, LABEL_CLS } from '@/lib/ui-classes'
import { type State, panel, warning } from './model'
import {
  IconAdjustments,
  IconFileSpreadsheet,
  IconClock,
  IconFolder,
  IconMessage,
} from '@tabler/icons-react'

export function Setup({
  feature,
  data,
  save,
  cancel,
  pending,
}: {
  feature: string
  data: State
  save: (body: unknown) => Promise<void>
  cancel: () => void
  pending: boolean
}) {
  const [s, set] = useState({
    ...data.settings,
    workers: { ...data.settings.workers, ...data.healthWorkers },
    root: data.roots.includes(data.settings.root) ? data.settings.root : '',
  })
  const [remove, removeGroup] = useState<Record<string, boolean>>({})
  const [error, fail] = useState('')
  const typed = !!data.settings.targets
  const backup = feature === 'backup'
  const removable = !feature.startsWith('health-') && Object.keys(data.formats).length > 1
  const health = feature.startsWith('health-')
  const firstHealthSetup = health && !Object.values(data.healthCounts ?? {}).some(Boolean)
  const section = panel + ' p-5 space-y-4'
  const heading = 'flex items-center gap-2 font-semibold text-sm'
  return (
    <form
      className="space-y-5"
      onSubmit={async (event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const uploads: Record<string, string | null> = {}
        fail('')
        try {
          for (const name of typed ? [] : Object.keys(data.formats)) {
            const f = form.get(name)
            if (remove[name]) uploads[name] = null
            else if (f instanceof File && f.name) {
              if (!f.name.toLowerCase().endsWith('.csv') || !f.size || f.size > 8 * 1024 * 1024)
                throw new Error('Choose a nonempty CSV up to 8 MiB.')
              uploads[name] = await f.text()
            }
          }
          await save({
            ...s,
            targets: undefined, // The device list is edited on the feature page.
            uploads,
            options: Object.fromEntries(
              data.settings.options.map(({ key }) => [key, form.get('option-' + key)]),
            ),
            token: form.get('token'),
            room: form.get('room'),
            action: firstHealthSetup ? 'setup-health' : 'save',
          })
        } catch (e) {
          fail((e as Error).message)
        }
      }}
    >
      {!typed && (
        <div className={section}>
          <h2 className={heading}>
            <IconFileSpreadsheet size={18} /> Device inventory
          </h2>
          <p className="text-sm text-muted-foreground">
            {backup
              ? 'Add one or more groups. Each group has its own folder and worker pool.'
              : 'Upload one CSV for both health checks. Device types containing “apic” go to ACI. All other rows go to Legacy. Each platform present in the file replaces its saved device list.'}{' '}
            Upload UTF-8 CSV files with or without the template header. Saved credentials are
            encrypted. Leave a file blank to keep the current inventory.
          </p>
          {firstHealthSetup ? (
            <p className="text-sm">
              Schedule and Webex apply to every platform in your first CSV. You can adjust each
              platform separately after saving.
            </p>
          ) : (
            health && (
              <p className="text-sm">
                ACI · {data.healthCounts?.['health-aci'] ?? 0} saved &nbsp; / &nbsp; Legacy ·{' '}
                {data.healthCounts?.['health-legacy'] ?? 0} saved. Schedule and Webex settings apply
                to {feature === 'health-aci' ? 'ACI' : 'Legacy'} only.
              </p>
            )
          )}
          {Object.entries(data.formats).map(([name, format]) => (
            <div key={name} className="grid gap-3 border-t pt-4 sm:grid-cols-[1fr_auto]">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <label htmlFor={name} className="font-medium">
                    {health ? 'ACI and Legacy devices' : name}
                  </label>
                  {!health && s.counts[name] > 0 && (
                    <span className="text-xs text-muted-foreground">{s.counts[name]} saved</span>
                  )}
                  <a
                    download={health ? 'health-check.csv' : feature + '-' + name + '.csv'}
                    href={'data:text/csv;charset=utf-8,' + encodeURIComponent(format + '\r\n')}
                    className="text-xs text-primary underline underline-offset-4"
                  >
                    CSV template
                  </a>
                  {removable && s.counts[name] > 0 && (
                    <label className="flex items-center gap-1 text-xs">
                      <input
                        type="checkbox"
                        checked={!!remove[name]}
                        onChange={(e) => removeGroup({ ...remove, [name]: e.target.checked })}
                      />
                      Remove
                    </label>
                  )}
                </div>
                <code className="block text-xs break-all text-muted-foreground">{format}</code>
                <input
                  className="w-full cursor-pointer truncate rounded-lg border border-dashed p-2 text-xs file:mr-3 file:cursor-pointer file:rounded-md file:bg-muted file:px-3 file:py-1.5 file:font-medium disabled:opacity-40"
                  id={name}
                  name={name}
                  type="file"
                  accept=".csv"
                  disabled={remove[name]}
                />
              </div>
              <div className="flex flex-wrap gap-3">
                {(health ? ['APIC', 'Devices'] : [name]).map((group) => {
                  const label = health
                    ? group === 'APIC'
                      ? 'ACI workers'
                      : 'Legacy workers'
                    : 'Workers'
                  return (
                    <label key={group} className="w-32">
                      <span className={LABEL_CLS}>{label}</span>
                      <input
                        className={INPUT_CLS}
                        aria-label={health ? label : name + ' workers'}
                        type="number"
                        min="1"
                        max="100"
                        required
                        disabled={health && group !== name && data.otherBusy}
                        value={(s.workers[group] ?? 10) || ''}
                        onChange={(e) =>
                          set({ ...s, workers: { ...s.workers, [group]: Number(e.target.value) } })
                        }
                      />
                    </label>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}
      {data.settings.options.length > 0 && (
        <div className={section}>
          <h2 className={heading}>
            <IconAdjustments size={18} /> {feature === 'cutover' ? 'Branch rules' : 'Options'}
          </h2>
          <div className="grid gap-4 md:grid-cols-2">
            {data.settings.options.map((option) => (
              <label key={option.key} className="block">
                <span className={LABEL_CLS}>{option.label}</span>
                <input
                  className={INPUT_CLS}
                  name={'option-' + option.key}
                  type={option.secret ? 'password' : 'text'}
                  autoComplete={option.secret ? 'new-password' : 'off'}
                  defaultValue={option.value}
                  placeholder={
                    option.secret && option.saved
                      ? 'Saved · leave blank to keep, or type none to clear'
                      : ''
                  }
                />
                <span className="mt-1 block text-xs text-muted-foreground">{option.help}</span>
              </label>
            ))}
          </div>
          {feature === 'branch-audit' && (
            <p className="text-xs text-muted-foreground">
              Leave a field blank to skip that check. Separate several values with spaces or commas.
            </p>
          )}
        </div>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {feature !== 'cutover' && (
          <div className={section}>
            <h2 className={heading}>
              <IconClock size={18} /> Schedule{' '}
              <span className="ml-auto text-xs font-normal text-muted-foreground">{data.zone}</span>
            </h2>
            <label className="block">
              <span className={LABEL_CLS}>Frequency</span>
              <select
                className={SELECT_CLS}
                value={s.cadence}
                onChange={(e) => set({ ...s, cadence: e.target.value })}
              >
                {Object.entries({
                  manual: 'Manual only',
                  hourly: 'Hourly',
                  daily: 'Daily',
                  weekly: 'Weekly',
                  interval: 'Every N minutes',
                }).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {s.cadence === 'weekly' && (
              <label className="block">
                <span className={LABEL_CLS}>Day</span>
                <select
                  className={SELECT_CLS}
                  value={s.weekday}
                  onChange={(e) => set({ ...s, weekday: Number(e.target.value) })}
                >
                  {[
                    'Monday',
                    'Tuesday',
                    'Wednesday',
                    'Thursday',
                    'Friday',
                    'Saturday',
                    'Sunday',
                  ].map((day, i) => (
                    <option value={i} key={day}>
                      {day}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {s.cadence === 'interval' ? (
              <label className="block">
                <span className={LABEL_CLS}>Minutes between runs</span>
                <input
                  type="number"
                  required
                  min={5}
                  max={43200}
                  className={INPUT_CLS}
                  value={s.minutes || ''}
                  onChange={(e) => set({ ...s, minutes: Number(e.target.value) })}
                />
              </label>
            ) : s.cadence === 'hourly' ? (
              <label className="block">
                <span className={LABEL_CLS}>Minute of each hour</span>
                <select
                  className={SELECT_CLS}
                  value={s.time.slice(3)}
                  onChange={(e) => set({ ...s, time: '00:' + e.target.value })}
                >
                  {Array.from({ length: 60 }, (_, i) => (
                    <option key={i}>{String(i).padStart(2, '0')}</option>
                  ))}
                </select>
              </label>
            ) : (
              s.cadence !== 'manual' && (
                <label className="block">
                  <span className={LABEL_CLS}>Start time</span>
                  <input
                    required
                    type="time"
                    className={INPUT_CLS}
                    value={s.time}
                    onChange={(e) => set({ ...s, time: e.target.value })}
                  />
                </label>
              )
            )}
          </div>
        )}
        {typed && (
          <div className={section}>
            <h2 className={heading}>
              <IconAdjustments size={18} /> Devices at the same time
            </h2>
            {Object.keys(data.formats).map((group) => (
              <label key={group} className="block">
                <span className={LABEL_CLS}>{group}</span>
                <input
                  className={INPUT_CLS}
                  type="number"
                  min="1"
                  max="100"
                  required
                  value={(s.workers[group] ?? 10) || ''}
                  onChange={(e) =>
                    set({ ...s, workers: { ...s.workers, [group]: Number(e.target.value) } })
                  }
                />
              </label>
            ))}
          </div>
        )}
        {backup && (
          <div className={section}>
            <h2 className={heading}>
              <IconFolder size={18} />
              Backup storage
            </h2>
            <label className="block">
              <span className={LABEL_CLS}>Worker volume</span>
              <select
                className={SELECT_CLS}
                value={s.root}
                required
                onChange={(e) => set({ ...s, root: e.target.value })}
              >
                {!s.root && (
                  <option disabled value="">
                    Choose a mounted volume
                  </option>
                )}
                {data.roots.map((root) => (
                  <option key={root}>{root}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className={LABEL_CLS}>Subfolder (optional)</span>
              <input
                className={INPUT_CLS}
                value={s.folder}
                placeholder="network/archive"
                onChange={(e) => set({ ...s, folder: e.target.value })}
              />
            </label>
            <p className="text-xs break-all text-muted-foreground">
              New files go to{' '}
              {[s.root, s.folder, 'backup', '<run>', '<group>'].filter(Boolean).join('/')}. Keep
              older volumes mounted to browse their history.
            </p>
          </div>
        )}
        {(backup || health) && (
          <div className={section}>
            <h2 className={heading}>
              <IconMessage size={18} />
              Webex
            </h2>
            <label className="block">
              <span className={LABEL_CLS}>
                Send {backup ? 'summary and failures' : 'summary and reports'}
              </span>
              <select
                className={SELECT_CLS}
                value={s.webex}
                onChange={(e) => set({ ...s, webex: e.target.value })}
              >
                <option value="environment">Use server settings</option>
                <option value="custom">Set bot and room here</option>
                <option value="off">Off</option>
              </select>
            </label>
            {s.webex === 'custom' &&
              ['token', 'room'].map((key) => (
                <label key={key} className="block">
                  <span className={LABEL_CLS}>{key === 'token' ? 'Bot token' : 'Room ID'}</span>
                  <input
                    className={INPUT_CLS}
                    type="password"
                    name={key}
                    autoComplete="new-password"
                    placeholder={s.customSaved ? 'Saved · leave blank to keep' : ''}
                  />
                </label>
              ))}
            {s.webex === 'custom' && (
              <p className="text-xs text-muted-foreground">
                Choose Off and save to clear both saved values.
              </p>
            )}
            {(s.webex === 'off' || (!s.ready && s.webex === data.settings.webex)) && (
              <p className={warning}>
                Results won’t be forwarded to Webex without an enabled bot token and room ID.
              </p>
            )}
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {data.configured && (
          <Button variant="outline" type="button" onClick={cancel}>
            Cancel
          </Button>
        )}
        <Button disabled={pending || data.busy}>{pending ? 'Saving…' : 'Save settings'}</Button>
      </div>
    </form>
  )
}
