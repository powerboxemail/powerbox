import { useMemo, useSyncExternalStore } from 'react'
import type { PresenceNotice } from './live'

export type PresenceActor = PresenceNotice['actors'][number]
export type PresenceState = 'viewing' | 'replying' | 'idle'

type Sender = (threadId: string | null, state: PresenceState) => void

const EMPTY: readonly PresenceActor[] = []
const byThread = new Map<string, readonly PresenceActor[]>()
const listeners = new Set<() => void>()
let sender: Sender | null = null
let active: { threadId: string; state: Exclude<PresenceState, 'idle'> } | null = null

function notify() {
  for (const listener of listeners) listener()
}

export function registerPresenceSender(next: Sender | null) {
  sender = next
  if (sender && active) sender(active.threadId, active.state)
}

export function applyPresenceNotice(notice: PresenceNotice) {
  if (notice.actors.length) byThread.set(notice.threadId, notice.actors)
  else byThread.delete(notice.threadId)
  notify()
}

export function clearPresence() {
  if (!byThread.size) return
  byThread.clear()
  notify()
}

export function announcePresence(threadId: string | null, state: PresenceState) {
  active =
    threadId && state !== 'idle' ? { threadId, state } : null
  sender?.(threadId, state)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useThreadPresence(threadId: string, myEmail: string) {
  const raw = useSyncExternalStore(
    subscribe,
    () => byThread.get(threadId) ?? EMPTY,
    () => EMPTY,
  )
  return useMemo(() => {
    const self = myEmail.trim().toLowerCase()
    const others = raw.filter((a) => a.email.trim().toLowerCase() !== self)
    return {
      others,
      replying: others.filter((a) => a.state === 'replying'),
      viewing: others.filter((a) => a.state === 'viewing'),
    }
  }, [raw, myEmail])
}
