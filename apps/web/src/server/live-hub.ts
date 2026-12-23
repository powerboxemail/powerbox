import { DurableObject } from 'cloudflare:workers'
import { d1Store } from '@powerbox/storage'
import edition from '#edition'
import { nextDue, sendDue } from './schedule'
import { afterScheduledSend } from './apps/runtime'

export type PresenceState = 'viewing' | 'replying' | 'idle'

export type PresenceActor = {
  email: string
  name?: string
  state: Exclude<PresenceState, 'idle'>
}

type SocketMeta = {
  email: string
  name?: string
  threadId?: string | null
  state?: PresenceState
  at?: number
}

const PRESENCE_TTL_MS = 60_000

/**
 * One per workspace: the open tabs' WebSockets, told when something changed
 * so they refresh at once instead of on their next poll, plus ephemeral
 * team presence (viewing/replying collision indicators per thread). It also
 * wakes up to send the workspace's scheduled mail on time.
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
    const version = new URL(request.url).pathname.startsWith('/api/v1/')
      ? 'v1'
      : 'v0'
    this.ctx.acceptWebSocket(server, [version])
    const email = request.headers.get('x-powerbox-actor-email') || ''
    const name = request.headers.get('x-powerbox-actor-name') || undefined
    if (email) {
      server.serializeAttachment({ email, ...(name ? { name } : {}) } satisfies SocketMeta)
    }
    return new Response(null, { status: 101, webSocket: client })
  }

  /** Wakes at `at` to send scheduled mail, unless it wakes sooner anyway. */
  async wakeAt(at: number, workspace?: string) {
    if (workspace) await this.ctx.storage.put('workspace', workspace)
    const set = await this.ctx.storage.getAlarm()
    if (set === null || set > at) await this.ctx.storage.setAlarm(at)
  }

  async alarm() {
    const id = await this.ctx.storage.get<string>('workspace')
    const workspace = await edition.workspace({ id }, this.env)
    if (!workspace) return
    const db = d1Store(workspace.DB)
    const sent = await sendDue(
      workspace,
      db,
      Date.now,
      afterScheduledSend(workspace, this.ctx as unknown as ExecutionContext),
    )
    if (sent) await this.announce({ kind: 'change' })
    const next = await nextDue(db)
    // At least a second away, so a row that can't be claimed doesn't spin.
    if (next !== null)
      await this.wakeAt(Math.max(next, Date.now() + 1000))
  }

  /** Tells every open tab/device about a change. */
  async announce(notice: { kind: string; tab?: string; seq?: number }) {
    const legacy = JSON.stringify({
      kind: notice.kind,
      ...(notice.tab ? { tab: notice.tab } : {}),
    })
    const v1 = JSON.stringify(notice)
    for (const socket of this.ctx.getWebSockets()) {
      const tags = this.ctx.getTags(socket)
      const message = tags.includes('v1') ? v1 : legacy
      try {
        socket.send(message)
      } catch {
        // A socket that's closing misses this one; it refreshes on reconnect.
      }
    }
  }

  private broadcastPresence(threadId: string) {
    const now = Date.now()
    const byEmail = new Map<string, PresenceActor>()
    for (const s of this.ctx.getWebSockets()) {
      const meta = s.deserializeAttachment() as SocketMeta | null
      if (
        !meta?.email ||
        meta.threadId !== threadId ||
        !meta.state ||
        meta.state === 'idle' ||
        (meta.at && now - meta.at > PRESENCE_TTL_MS)
      )
        continue
      const prev = byEmail.get(meta.email)
      // Prefer 'replying' over 'viewing' if the same user has two tabs open.
      if (!prev || meta.state === 'replying') {
        byEmail.set(meta.email, {
          email: meta.email,
          ...(meta.name ? { name: meta.name } : {}),
          state: meta.state,
        })
      }
    }
    const payload = JSON.stringify({
      kind: 'presence',
      threadId,
      actors: [...byEmail.values()],
    })
    for (const s of this.ctx.getWebSockets()) {
      try {
        s.send(payload)
      } catch {}
    }
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return
    let parsed: { type?: unknown; threadId?: unknown; state?: unknown }
    try {
      parsed = JSON.parse(message) as typeof parsed
    } catch {
      return
    }
    if (parsed.type !== 'presence') return
    const meta = (socket.deserializeAttachment() as SocketMeta | null) ?? null
    if (!meta?.email) return
    const state =
      parsed.state === 'viewing' ||
      parsed.state === 'replying' ||
      parsed.state === 'idle'
        ? parsed.state
        : null
    if (!state) return
    const prevThread = meta.threadId ?? null
    const nextThread =
      typeof parsed.threadId === 'string' && parsed.threadId.length <= 600
        ? parsed.threadId
        : null
    socket.serializeAttachment({
      ...meta,
      threadId: state === 'idle' ? null : nextThread,
      state,
      at: Date.now(),
    } satisfies SocketMeta)
    if (prevThread && prevThread !== nextThread)
      this.broadcastPresence(prevThread)
    if (nextThread) this.broadcastPresence(nextThread)
  }

  async webSocketClose(socket: WebSocket, code: number) {
    const meta = socket.deserializeAttachment() as SocketMeta | null
    const prevThread = meta?.threadId
    if (meta && prevThread) {
      socket.serializeAttachment({ ...meta, threadId: null, state: 'idle' })
    }
    try {
      socket.close(code === 1005 ? 1000 : code)
    } catch {
      // Already closed.
    }
    if (prevThread) this.broadcastPresence(prevThread)
  }
}
