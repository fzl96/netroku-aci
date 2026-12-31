import { useState } from 'react'
import { INPUT_CLS } from '@/lib/ui-classes'
import { tools } from '@/lib/mcp/catalog'
import {
  button,
  card,
  date,
  grid,
  primary,
  status,
  type Data,
  type Save,
  type Token,
} from './shared'

const labels = {
  rpm: 'Requests per minute',
  concurrency: 'Concurrent requests',
  retention: 'Audit retention (days)',
  timeout: 'Query timeout (seconds)',
  pageSize: 'Default page size',
  maxPage: 'Maximum page size',
}
function Numbers({ defaults }: { defaults: Partial<Record<keyof typeof labels, number>> }) {
  return (
    <div className={grid}>
      {Object.entries(labels).map(([k, label]) => {
        const value = defaults[k as keyof typeof labels]
        return value == null ? null : (
          <label key={k}>
            {label}
            <input
              className={INPUT_CLS}
              type="number"
              name={k}
              defaultValue={value}
              min="1"
              required
            />
          </label>
        )
      })}
    </div>
  )
}
export function Config({ data, save }: { data: Data; save: Save }) {
  const { config } = data
  return (
    <form
      className={card}
      onSubmit={(e) => {
        e.preventDefault()
        const f = new FormData(e.currentTarget)
        void save({
          action: 'config',
          data: {
            enabled: f.has('enabled'),
            ...Object.fromEntries(Object.keys(labels).map((k) => [k, Number(f.get(k))])),
          },
        })
      }}
    >
      <label className="flex items-center gap-2 font-semibold">
        <input name="enabled" type="checkbox" defaultChecked={config.enabled} />
        Enable MCP server
      </label>
      <p className="text-subtle">
        Disabling blocks new requests without revoking tokens. Rate and concurrency defaults apply
        to new tokens. Reducing retention immediately removes older events.
      </p>
      <Numbers defaults={config} />
      <button className={primary}>Save configuration</button>
    </form>
  )
}
export function Access({ data, save }: { data: Data; save: Save }) {
  const [editing, setEditing] = useState<Token | null | undefined>()
  const t = editing
  const [defaultExpiry] = useState(() => new Date(Date.now() + 90 * 86400000))
  const expires = t ? t.expiresAt : defaultExpiry
  if (editing !== undefined)
    return (
      <form
        className={card}
        onSubmit={async (e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          const value = String(f.get('expires'))
          const ok = await save({
            action: t ? 'edit' : 'create',
            ...(!t ? {} : { id: t.id }),
            data: {
              name: f.get('name'),
              tools: f.getAll('tool'),
              links: f.has('links'),
              networks: String(f.get('networks'))
                .split(/[\s,]+/)
                .filter(Boolean),
              rpm: Number(f.get('rpm')),
              concurrency: Number(f.get('concurrency')),
              expiresAt: value ? new Date(value + 'Z').toISOString() : null,
            },
          })
          if (ok) setEditing(undefined)
        }}
      >
        <h3 className="font-semibold">{t ? 'Edit token' : 'New access token'}</h3>
        <div className={grid}>
          <label>
            Client name
            <input
              name="name"
              className={INPUT_CLS}
              defaultValue={t?.name}
              required
              maxLength={80}
              placeholder="OpenClaw Production"
            />
          </label>
          <label>
            Expires (UTC, blank for never)
            <input
              className={INPUT_CLS}
              type="datetime-local"
              name="expires"
              defaultValue={expires ? new Date(expires).toISOString().slice(0, 16) : ''}
            />
          </label>
          <label>
            Allowed IPs or CIDRs
            <input
              className={INPUT_CLS}
              name="networks"
              placeholder="Any address"
              defaultValue={t?.networks.join(', ')}
            />
          </label>
        </div>
        {!data.proxy && (
          <p className="text-subtle">
            IP restrictions deny all requests until a trusted proxy is configured.
          </p>
        )}
        <Numbers
          defaults={{
            rpm: t?.rpm ?? data.config.rpm,
            concurrency: t?.concurrency ?? data.config.concurrency,
          }}
        />
        <fieldset>
          <legend className="mb-3 font-semibold">Allowed tools</legend>
          <p className="mb-3 text-xs text-subtle">
            Inventory tools expose management IPs, serial numbers and asset tags. Each grant covers
            all matching records.
          </p>
          <div className={grid}>
            {tools.map((name) => (
              <label className="flex items-center gap-2 font-mono text-xs" key={name}>
                <input
                  type="checkbox"
                  name="tool"
                  value={name}
                  defaultChecked={t ? t.tools.includes(name) : name === 'search_endpoints'}
                />
                {name}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex gap-2">
          <input type="checkbox" name="links" defaultChecked={t?.links ?? true} />
          Include authenticated Netroku links
        </label>
        <div className="flex gap-2">
          <button className={primary}>{t ? 'Save changes' : 'Generate token'}</button>
          <button type="button" className={button} onClick={() => setEditing(undefined)}>
            Cancel
          </button>
        </div>
      </form>
    )
  return (
    <section className={card}>
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Access tokens</h3>
        <button className={primary} onClick={() => setEditing(null)}>
          New token
        </button>
      </div>
      {!data.tokens.length && (
        <p className="text-subtle">
          Create one token per client to control access and track usage.
        </p>
      )}
      {data.tokens.map((token) => (
        <div
          key={token.id}
          className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4"
        >
          <div>
            <strong>{token.name}</strong> · {status(token)} · {token.tools.length} tools
            <p className="mt-1 text-xs text-subtle">
              Last used {date(token.lastUsedAt)} · Expires {date(token.expiresAt)}
            </p>
          </div>
          {!token.revokedAt && (
            <div className="flex gap-2">
              <button className={button} onClick={() => setEditing(token)}>
                Edit
              </button>
              {(['rotate', 'revoke'] as const).map((action) => (
                <button
                  key={action}
                  className={button + ' capitalize'}
                  onClick={() => {
                    if (
                      confirm(
                        action +
                          ' ' +
                          token.name +
                          '? The current secret will immediately stop working.',
                      )
                    )
                      void save({ action, id: token.id })
                  }}
                >
                  {action}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
