import { useState } from 'react'
import { INPUT_CLS } from '@/lib/ui-classes'
import { card, Code } from './shared'

export function Setup() {
  const [url, setUrl] = useState(() => window.location.origin + '/api/mcp')
  const headers = { Authorization: 'Bearer ${NETROKU_MCP_TOKEN}' }
  const entry = { url, transport: 'streamable-http', headers }
  return (
    <section className={card}>
      <h3 className="font-semibold">Connect over Streamable HTTP</h3>
      <label className="block">
        Private server URL
        <input value={url} onChange={(e) => setUrl(e.target.value)} className={INPUT_CLS} />
      </label>
      <p>
        Enable MCP and create a token per client. Use a private address reachable from the client.
        Keep the secret in its environment. Use HTTPS across hosts.
      </p>
      <h4 className="font-semibold">OpenClaw</h4>
      <p>
        Merge into your configuration. Set NETROKU_MCP_TOKEN in the gateway environment and replace
        the group ID. Use a dedicated account since this sender policy admits all members of listed
        groups.
      </p>
      <Code
        text={JSON.stringify(
          {
            mcp: { servers: { netroku: entry } },
            channels: {
              whatsapp: {
                dmPolicy: 'disabled',
                groups: { '<approved-group-id>@g.us': { requireMention: true } },
                groupPolicy: 'open',
                historyLimit: 0,
              },
            },
          },
          null,
          2,
        )}
      />
      <Code text="openclaw mcp doctor netroku --probe" />
      <p>
        Replies to the bot can count as mentions. Verify group routing before enabling production
        data. Set the agent instructions to answer in the sender’s language and flag stale or
        historical results.
      </p>
      <h4 className="font-semibold">Generic MCP client</h4>
      <Code text={JSON.stringify(entry, null, 2)} />
      <h4 className="font-semibold">Claude Desktop</h4>
      <p>
        For desktop installations with a trusted local HTTP bridge, point the command to its
        installed executable. Provide NETROKU_AUTH as the complete Bearer header in the bridge
        environment.
      </p>
      <Code
        text={JSON.stringify(
          {
            mcpServers: {
              netroku: {
                command: '/absolute/path/to/mcp-remote',
                args: [url, '--header', 'Authorization:${NETROKU_AUTH}'],
              },
            },
          },
          null,
          2,
        )}
      />
      <h4 className="font-semibold">Troubleshooting</h4>
      <p>
        404 — enable the server. 401 — verify the token, expiration and proxy IP rules. 403 — verify
        the origin. 429 — reduce request frequency. Missing tool — review token permissions.
      </p>
    </section>
  )
}
