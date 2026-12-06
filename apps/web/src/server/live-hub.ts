import { DurableObject } from 'cloudflare:workers'

/**
 * One per workspace: the open tabs' WebSockets, told when something changed
 * so they refresh at once instead of on their next poll. A notice says only
 * what kind of change it was and which tab made it, never what changed, so a
 * tab still loads everything through the API with its own session.
 *
 * Sockets hibernate between notices, and the edge answers keep-alive pings
 * itself, so an idle tab costs nothing.
 */
export class LiveHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('ping', 'pong'),
    )
  }

  async fetch(request: Request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return new Response('Expected a WebSocket.', { status: 426 })
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  /** Tells every open tab about a change. */
  async announce(notice: { kind: string; tab?: string }) {
    const message = JSON.stringify(notice)
    for (const socket of this.ctx.getWebSockets())
      try {
        socket.send(message)
      } catch {
        // A socket that's closing misses this one; it refreshes on reconnect.
      }
  }

  async webSocketMessage() {
    // Tabs only listen. Pings are answered without waking this object.
  }

  async webSocketClose(socket: WebSocket, code: number) {
    try {
      socket.close(code === 1005 ? 1000 : code)
    } catch {
      // Already closed.
    }
  }
}
