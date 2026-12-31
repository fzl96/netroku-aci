export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { cleanup } = await import('./lib/mcp/service')
    const sweep = () => cleanup().catch(() => console.warn('MCP audit retention sweep failed'))
    void sweep()
    setInterval(sweep, 3600000).unref()
  }
}
