import { useSyncExternalStore } from 'react'
import type { Draft, Session } from '../model'
import { api } from '../mail-api'

/**
 * Which drafts are open: in the compose dock, or inline in a conversation
 * under the message they answer. Survives reloads in localStorage (best
 * effort); the drafts themselves live on the server.
 */
export type OpenDraft = { id: string; minimized: boolean }
/** A reply or forward written inside conversation `thread`, after message `after`. */
export type InlineDraft = { id: string; thread: string; after: string }

const KEY = 'powerbox.compose'
const INLINE_KEY = 'powerbox.compose.inline'
const MAX_OPEN = 4
const MAX_INLINE = 12
const isId = (id: unknown) =>
  typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)
let open: OpenDraft[] = read<OpenDraft>(KEY, (d) => isId(d?.id)).slice(
  -MAX_OPEN,
)
let inline: InlineDraft[] = read<InlineDraft>(
  INLINE_KEY,
  (d) =>
    isId(d?.id) && typeof d.thread === 'string' && typeof d.after === 'string',
).slice(-MAX_INLINE)
const listeners = new Set<() => void>()
/**
 * What a draft holds as its window opens, so there's nothing to wait for.
 * One at version 0 is only here: its first save creates it.
 */
const fresh = new Map<string, Draft>()

function read<T>(key: string, valid: (value: T) => boolean): T[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]') as T[]
    return Array.isArray(value) ? value.filter(valid) : []
  } catch {
    return []
  }
}

function set(next: OpenDraft[], nextInline = inline) {
  open = next
  inline = nextInline
  for (const id of fresh.keys()) if (!isOpen(id)) fresh.delete(id)
  try {
    // A reload couldn't bring back a draft the server doesn't have.
    localStorage.setItem(
      KEY,
      JSON.stringify(open.filter((d) => fresh.get(d.id)?.version !== 0)),
    )
    localStorage.setItem(INLINE_KEY, JSON.stringify(inline))
  } catch {
    // Storage can be unavailable (private mode); the dock still works.
  }
  for (const l of listeners) l()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function useOpenDrafts() {
  return useSyncExternalStore(
    subscribe,
    () => open,
    () => open,
  )
}

/** The draft written inline in a conversation, if any. */
export function useInlineDraft(thread: string) {
  const all = useSyncExternalStore(
    subscribe,
    () => inline,
    () => inline,
  )
  return all.find((d) => d.thread === thread) ?? null
}

/** Opens (or focuses) a draft in the dock. The oldest window closes past the limit; it stays in Drafts. */
export function openDraft(id: string) {
  const rest = open.filter((d) => d.id !== id)
  set(
    [...rest, { id, minimized: false }].slice(-MAX_OPEN),
    inline.filter((d) => d.id !== id),
  )
}

/**
 * Shows a draft inline in its conversation. A conversation holds one: one
 * already there moves to the dock, minimised, so nothing is lost.
 */
export function openInline(draft: InlineDraft) {
  const previous = inline.find(
    (d) => d.thread === draft.thread && d.id !== draft.id,
  )
  let dock = open.filter((d) => d.id !== draft.id)
  if (previous)
    dock = [
      ...dock.filter((d) => d.id !== previous.id),
      { id: previous.id, minimized: true },
    ].slice(-MAX_OPEN)
  set(
    dock,
    [
      ...inline.filter((d) => d.thread !== draft.thread && d.id !== draft.id),
      draft,
    ].slice(-MAX_INLINE),
  )
}

/** Moves an inline draft to the dock. */
export const popOut = (id: string) => openDraft(id)

/** Where a draft is open, to put it back there later (see send-queue.ts). */
export type Placement =
  { id: string; inline: InlineDraft } | { id: string; inline?: undefined }

export function placementOf(id: string): Placement {
  const found = inline.find((d) => d.id === id)
  return found ? { id, inline: found } : { id }
}

/** Opens a draft where it was: inline in its conversation, or in the dock. */
export function restoreDraft(placement: Placement) {
  if (placement.inline) openInline(placement.inline)
  else openDraft(placement.id)
}

/** Whether a draft is open anywhere. */
export const isOpen = (id: string) =>
  open.some((d) => d.id === id) || inline.some((d) => d.id === id)

/** Hears every change to which drafts are open. */
export const watchOpen = subscribe

export function closeDraft(id: string) {
  set(
    open.filter((d) => d.id !== id),
    inline.filter((d) => d.id !== id),
  )
}

export function setMinimized(id: string, minimized: boolean) {
  set(open.map((d) => (d.id === id ? { ...d, minimized } : d)))
}

export const freshDraft = (id: string) => fresh.get(id)

/** The server has this draft, and may have a newer one than `fresh`. */
export function draftStored(id: string) {
  const draft = fresh.get(id)
  fresh.delete(id)
  if (draft?.version === 0) set(open)
}

export const signatureBlock = (html: string | null | undefined) =>
  html ? `<div data-signature="">-- <br>${html}</div>` : ''

/** Opens a new message at once, without the server: closing it untouched leaves nothing behind. */
export function composeNew(
  { identities }: Pick<Session, 'identities'>,
  input: { from?: string; to?: string; subject?: string } = {},
) {
  const sender =
    identities.find((i) => i.address === input.from) ?? identities[0]
  const draft: Draft = {
    id: crypto.randomUUID(),
    from: sender?.address ?? '',
    to: input.to ?? '',
    cc: '',
    bcc: '',
    subject: input.subject ?? '',
    html: `<div><br></div>${signatureBlock(sender?.signature)}`,
    version: 0,
    updatedAt: Date.now(),
    attachments: [],
  }
  fresh.set(draft.id, draft)
  openDraft(draft.id)
  return draft
}

export type ComposeMode = 'reply' | 'replyAll' | 'forward'

/**
 * Creates a reply or forward on the server (signature, quote, forwarded
 * files) and opens it: inline in a conversation when `inline` names one,
 * otherwise in the dock.
 */
export async function compose(
  input: {
    from?: string
    to?: string
    subject?: string
    parent: string
    mode?: ComposeMode
  },
  where?: { inline: string },
) {
  let timeZone: string | undefined
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    // The quote's date falls back to UTC.
  }
  const draft = await api<Draft & { notice?: string }>('draft/new', {
    ...input,
    ...(timeZone ? { timeZone } : {}),
  })
  fresh.set(draft.id, draft)
  if (where)
    openInline({ id: draft.id, thread: where.inline, after: input.parent })
  else openDraft(draft.id)
  return draft
}
