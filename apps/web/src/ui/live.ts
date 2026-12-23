import { tabId } from '../mail-api'

const RETRY_MAX_MS = 5 * 60_000
const PING_MS = 30_000
/** Changes come in bursts (a run of moves, a thread arriving); one refresh covers them. */
const SETTLE_MS = 250

export type PresenceNotice = {
  threadId: string
  actors: { email: string; name?: string; state: 'viewing' | 'replying' }[]
}

/**
 * Listens for "something changed" from the workspace (see server/live.ts)
 * and calls `refresh` when another tab or new mail changed something.
 * Also supports sending/receiving ephemeral team presence per thread.
 */
export function listen(
  refresh: () => void,
  onConnected: (connected: boolean) => void,
  onPresence?: (notice: PresenceNotice) => void,
  /** Mail arrived in the inbox. Runs even while the tab is in the background. */
  onMail?: () => void,
) {
  let socket: WebSocket | null = null
  let stopped = false
  let failures = 0
  let opened = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let ping: ReturnType<typeof setInterval> | undefined
  let settle: ReturnType<typeof setTimeout> | undefined
  const soon = () => {
    clearTimeout(settle)
    settle = setTimeout(refresh, SETTLE_MS)
  }
  const connect = () => {
    clearTimeout(retry)
    retry = undefined
    if (stopped || socket || typeof WebSocket === 'undefined') return
    const url = new URL('/api/live', location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(url)
    socket = ws
    ws.onopen = () => {
      failures = 0
      onConnected(true)
      // After a reconnect, catch up on anything missed while it was down.
      if (opened) soon()
      opened = true
      ping = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('ping')
      }, PING_MS)
    }
    ws.onmessage = (event) => {
      if (event.data === 'pong') return
      try {
        const notice = JSON.parse(String(event.data)) as {
          kind?: string
          tab?: string
          threadId?: string
          actors?: PresenceNotice['actors']
        }
        if (
          notice.kind === 'presence' &&
          notice.threadId &&
          Array.isArray(notice.actors)
        ) {
          onPresence?.({ threadId: notice.threadId, actors: notice.actors })
          return
        }
        if (notice.tab === tabId()) return
        if (notice.kind === 'mail') onMail?.()
      } catch {
        return
      }
      soon()
    }
    ws.onclose = () => {
      clearInterval(ping)
      if (socket === ws) socket = null
      onConnected(false)
      if (stopped) return
      retry = setTimeout(
        connect,
        Math.min(RETRY_MAX_MS, 1000 * 2 ** failures++),
      )
    }
  }
  connect()
  return {
    /** Announces viewing/replying/idle state on a thread to teammates. */
    presence(threadId: string | null, state: 'viewing' | 'replying' | 'idle') {
      if (socket?.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify({ type: 'presence', threadId, state }))
    },
    /** Reconnects now if it's down, as when the tab comes back into view. */
    wake() {
      if (!socket) {
        failures = 0
        connect()
      }
    },
    stop() {
      stopped = true
      clearTimeout(retry)
      clearTimeout(settle)
      clearInterval(ping)
      socket?.close(1000)
    },
  }
}
