import assert from 'node:assert/strict'
import test from 'node:test'
import { PowerboxMcpBridge } from '../src/index.ts'

test('PowerboxMcpBridge forwards JSON-RPC requests to /api/v1/mcp and suppresses notifications', async () => {
  const seen: Array<{ url: string; body: Record<string, unknown> }> = []
  const bridge = new PowerboxMcpBridge({
    baseUrl: 'https://app.powerbox.email',
    apiKey: 'pb_live_agent_key',
    fetch: async (input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      seen.push({ url: String(input), body: parsed })
      return Response.json({
        jsonrpc: '2.0',
        id: parsed.id,
        result: { tools: [{ name: 'search_messages' }, { name: 'extract_verification_code' }] },
      })
    },
  })

  // Notification returns null.
  assert.equal(await bridge.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  assert.equal(seen.length, 0)

  // Request forwards cleanly to /api/v1/mcp.
  const res = await bridge.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/list' })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, 'https://app.powerbox.email/api/v1/mcp')
  assert.equal((res as { id: number }).id, 7)
})
