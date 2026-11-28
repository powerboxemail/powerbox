import { useSyncExternalStore } from 'react'
import type { Draft } from '../model'
import { api } from '../mail-api'

/**
 * Which drafts are open in the compose dock. Survives reloads in
 * localStorage (best effort); the drafts themselves live on the server.
 */
export type OpenDraft = { id: string; minimized: boolean }

const KEY = 'powerbox.compose'
const MAX_OPEN = 4
let open: OpenDraft[] = read()
const listeners = new Set<() => void>()

function read(): OpenDraft[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || '[]') as OpenDraft[]
    return Array.isArray(value)
      ? value
          .filter(
            (d) => typeof d?.id === 'string' && /^[0-9a-f-]{36}$/.test(d.id),
          )
          .slice(-MAX_OPEN)
      : []
  } catch {
    return []
  }
}

function set(next: OpenDraft[]) {
  open = next
  try {
    localStorage.setItem(KEY, JSON.stringify(open))
  } catch {
    // Storage can be unavailable (private mode); the dock still works.
  }
  for (const l of listeners) l()
}

export function useOpenDrafts() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => open,
    () => open,
  )
}

/** Opens (or focuses) a draft. The oldest window closes past the limit; it stays in Drafts. */
export function openDraft(id: string) {
  const rest = open.filter((d) => d.id !== id)
  set([...rest, { id, minimized: false }].slice(-MAX_OPEN))
}

export function closeDraft(id: string) {
  set(open.filter((d) => d.id !== id))
}

export function setMinimized(id: string, minimized: boolean) {
  set(open.map((d) => (d.id === id ? { ...d, minimized } : d)))
}

/** Creates a draft on the server (signature, reply quote) and opens it. */
export async function compose(
  input: {
    from?: string
    to?: string
    subject?: string
    parent?: string
  } = {},
) {
  const draft = await api<Draft>('draft/new', input)
  openDraft(draft.id)
  return draft
}
