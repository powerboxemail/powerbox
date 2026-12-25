import { useSyncExternalStore } from 'react'
import { inScope } from '../inbox-scope'

export type Counts = {
  inbox: number
  outbox: number
  drafts: number
  scheduled?: number
  /** Scheduled messages that couldn't be sent and need someone to look. */
  scheduledFailed?: number
  quarantine?: number
  notifications?: number
  byAddress: Record<string, number>
}
let counts: Counts = {
  inbox: 0,
  outbox: 0,
  drafts: 0,
  quarantine: 0,
  notifications: 0,
  byAddress: {},
}
const listeners = new Set<() => void>()

export function setCounts(next: Counts) {
  counts = next
  for (const l of listeners) l()
}
export function useCounts() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => counts,
    () => counts,
  )
}
export function unreadIn(c: Counts, scope?: string) {
  if (!scope) return c.inbox
  return Object.entries(c.byAddress)
    .filter(([a]) => inScope(scope, a))
    .reduce((n, [, v]) => n + v, 0)
}
