import { useState } from 'react'
import { z } from 'zod'
import { INPUT_CLS, SELECT_CLS } from '@/lib/ui-classes'
import { schemas, descriptions, tools, type Tool } from '@/lib/mcp/catalog'
import { simulate } from '@/lib/mcp/actions'
import { button, primary, card, grid, Code, status, type Data } from './shared'

function pretty(value: unknown) {
  return JSON.stringify(value, null, 2)
}
type Fields = Record<string, string>
function serialize(fields: Fields) {
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, v]) => v)
      .map(([k, v]) => [
        k,
        ['limit', 'offset'].includes(k) ? Number(v) : k === 'filters' ? JSON.parse(v) : v,
      ]),
  )
}
export function Playground({ data }: { data: Data }) {
  const available = data.tokens.filter((t) => status(t) === 'Active')
  const [token, setToken] = useState(available[0]?.id ?? '')
  const [tool, setTool] = useState<Tool>('search_endpoints')
  const [fields, setFields] = useState<Fields>({})
  const [json, setJson] = useState<string | null>(null)
  const [output, setOutput] = useState<{
    ms: number
    result: Awaited<ReturnType<typeof simulate>>
  }>()
  const [raw, setRaw] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const schema = z.toJSONSchema(schemas[tool])
  const result = output?.result
  function toggle() {
    try {
      if (json === null) setJson(pretty(serialize(fields)))
      else {
        const parsed = schemas[tool].parse(JSON.parse(json))
        setFields(
          Object.fromEntries(
            Object.entries(parsed).map(([k, v]) => [
              k,
              typeof v === 'object' ? pretty(v) : String(v),
            ]),
          ),
        )
        setJson(null)
      }
      setError('')
    } catch {
      setError('Correct the arguments before switching modes.')
    }
  }
  return (
    <section className={card}>
      <div className={grid}>
        <label>
          Simulate permissions
          <select className={SELECT_CLS} value={token} onChange={(e) => setToken(e.target.value)}>
            {!available.length && <option value="">Create an active token first</option>}
            {available.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Tool
          <select
            className={SELECT_CLS}
            value={tool}
            onChange={(e) => {
              setTool(e.target.value as Tool)
              setFields({})
              setJson(null)
              setOutput(undefined)
              setError('')
            }}
          >
            {tools.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <div className="self-end">
          <button className={button} onClick={toggle}>
            {json === null ? 'Edit JSON' : 'Use form'}
          </button>
        </div>
      </div>
      <p className="text-subtle">
        {descriptions[tool]} Simulation checks tool permissions and links only. IP and rate limits
        apply to real connections.
      </p>
      {json !== null ? (
        <textarea
          className={INPUT_CLS + ' font-mono'}
          rows={10}
          aria-label="Arguments"
          value={json}
          onChange={(e) => setJson(e.target.value)}
        />
      ) : (
        <div className={grid}>
          {Object.entries(schema.properties ?? {}).map(([name, s]) => {
            if (typeof s === 'boolean') return null
            const props = {
              value: fields[name] ?? '',
              onChange: (
                e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>,
              ) => setFields({ ...fields, [name]: e.target.value }),
            }
            return (
              <label className={name === 'filters' ? 'col-span-full' : ''} key={name}>
                {name}
                {schema.required?.includes(name) ? ' *' : ''}
                {s.enum ? (
                  <select {...props} className={SELECT_CLS}>
                    <option value="">Default</option>
                    {s.enum.map((v) => (
                      <option key={String(v)}>{String(v)}</option>
                    ))}
                  </select>
                ) : name === 'filters' ? (
                  <textarea
                    {...props}
                    className={INPUT_CLS + ' font-mono'}
                    placeholder={
                      tool.includes('inventory') || tool.includes('bd') || tool.includes('epg')
                        ? '{"and":[{"field":"name","operator":"contains","value":"prod"}]}'
                        : '{"and":[{"field":"node","operator":"eq","value":"101"}]}'
                    }
                  />
                ) : (
                  <input
                    {...props}
                    className={INPUT_CLS}
                    type={s.type === 'integer' ? 'number' : 'text'}
                  />
                )}
              </label>
            )
          })}
        </div>
      )}
      <button
        className={primary}
        disabled={busy || !token || !data.config.enabled}
        onClick={async () => {
          setBusy(true)
          setOutput(undefined)
          setError('')
          try {
            const input = schemas[tool].parse(json === null ? serialize(fields) : JSON.parse(json))
            const start = performance.now()
            const result = await simulate(token, tool, input)
            setOutput({ result, ms: Math.round(performance.now() - start) })
          } catch (e) {
            setError(
              e instanceof z.ZodError
                ? e.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', ')
                : 'Check JSON and server availability.',
            )
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy ? 'Running…' : data.config.enabled ? 'Run tool' : 'Enable MCP in Configuration'}
      </button>
      {error && <p role="alert">{error}</p>}
      {output && result && (
        <>
          <div className="flex items-center justify-between">
            <span>
              {output.ms} ms · {'error' in result ? result.error : result.total + ' results'}
            </span>
            <button className={button} onClick={() => setRaw(!raw)}>
              {raw ? 'Formatted' : 'Raw JSON'}
            </button>
          </div>
          {raw || 'error' in result ? (
            <Code text={pretty(result)} />
          ) : (
            <>
              {result.warning && <p>{result.warning}</p>}
              {result.fallback && <p>Historical matches only</p>}
              {result.rows.map((r, i) => (
                <dl className={grid + ' rounded-lg bg-muted p-4'} key={i}>
                  {Object.entries(r).map(([k, v]) => (
                    <div className="break-all" key={k}>
                      <dt className="text-xs text-subtle">{k}</dt>
                      <dd>
                        {typeof v === 'object' && v !== null ? (
                          <Code text={pretty(v)} />
                        ) : (
                          String(v ?? '—')
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              ))}
              <details>
                <summary>Response metadata</summary>
                <Code text={pretty({ ...result, rows: undefined })} />
              </details>
            </>
          )}
        </>
      )}
    </section>
  )
}
