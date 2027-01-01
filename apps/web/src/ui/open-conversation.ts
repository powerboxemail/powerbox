import { useSyncExternalStore } from 'react'
import type { OpenConversation } from '../client-edition'

/**
 * The conversation on screen, for UI outside its page, like an edition's
 * overlay. The conversation's page sets it while it's open.
 */
let current: OpenConversation | null = null
const listeners = new Set<() => void>()

export function setOpenConversation(next: OpenConversation | null) {
  if (
    current === next ||
    (current &&
      next &&
      current.thread === next.thread &&
      current.message === next.message &&
      current.address === next.address &&
      current.subject === next.subject &&
      current.folder === next.folder &&
      current.starred === next.starred &&
      current.muted === next.muted &&
      current.followUpAt === next.followUpAt)
  )
    return
  current = next
  for (const l of listeners) l()
}

export function useOpenConversation() {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    },
    () => current,
    () => null,
  )
}
