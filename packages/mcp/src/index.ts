import { createInterface } from 'node:readline'
import { PowerboxClient } from '@powerbox/sdk'

export interface JsonRpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export class PowerboxMcpBridge {
  private readonly client: PowerboxClient

  constructor(options: { baseUrl: string; apiKey: string; fetch?: typeof fetch }) {
    this.client = new PowerboxClient(options)
  }

  /**
   * Handles a single JSON-RPC 2.0 MCP message. Notifications (no id) return null.
   * Forwards `initialize`, `tools/list`, and `tools/call` to the Powerbox server's
   * `/api/v1/mcp` endpoint so server-side address scoping, permission modes,
   * recipient allowlists, and audit logs are always enforced authoritatively.
   */
  async handleMessage(msg: JsonRpcMessage): Promise<Record<string, unknown> | null> {
    if (msg.method === 'notifications/initialized' || msg.id === undefined) {
      return null
    }
    try {
      return await this.client.mcpRpc<Record<string, unknown>>(
        String(msg.method ?? ''),
        msg.params,
        msg.id ?? null,
      )
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: msg.id ?? null,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      }
    }
  }
}

export function startStdioMcpServer(options?: {
  baseUrl?: string
  apiKey?: string
}): void {
  const baseUrl = options?.baseUrl ?? process.env.POWERBOX_URL
  const apiKey = options?.apiKey ?? process.env.POWERBOX_API_KEY
  if (!baseUrl || !apiKey) {
    console.error('Set POWERBOX_URL and POWERBOX_API_KEY to run powerbox-mcp.')
    process.exit(1)
  }
  const bridge = new PowerboxMcpBridge({ baseUrl, apiKey })
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', async (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    try {
      const msg = JSON.parse(trimmed) as JsonRpcMessage
      const reply = await bridge.handleMessage(msg)
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
    } catch (err) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${String(err)}` },
        }) + '\n',
      )
    }
  })
}
