import { api, ApiError, tabId } from '../mail-api'
import {
  isOpen,
  restoreDraft,
  watchOpen,
  type Placement,
} from './compose-store'
import { undoSend } from './preferences'
import { toast } from './toast'

/**
 * Sending in the background, with Undo. Send closes the draft at once and
 * the message waits a few seconds (the Undo send setting) before it goes.
 * Undo, or opening the draft again, keeps it. If the tab closes first, the
 * message goes then, so closing the tab never loses a send. A send that
 * fails puts the draft back with the reason.
 */
type Pending = {
  placement: Placement
  force: boolean
  remindAt?: number | null
  toast: string
  timer: ReturnType<typeof setTimeout>
  onSent?: () => void
}

const pending = new Map<string, Pending>()
const failures = new Map<string, { message: string; flagged: boolean }>()
const savedReminders = new Map<string, number>()

export function takeFailure(id: string) {
  const failure = failures.get(id)
  failures.delete(id)
  return failure ?? null
}

export function takeReminder(id: string) {
  const until = savedReminders.get(id)
  savedReminders.delete(id)
  return until ?? null
}

export const isPending = (id: string) => pending.has(id)

export function queueSend(
  placement: Placement,
  options: { force?: boolean; remindAt?: number | null; onSent?: () => void } = {},
) {
  const { id } = placement
  cancel(id)
  const seconds = Number(undoSend.get().value) || 0
  const toastId = toast('Sending…', {
    type: seconds ? 'info' : 'loading',
    duration: Infinity,
    ...(seconds ? { action: { label: 'Undo', onAction: () => undo(id) } } : {}),
  })
  pending.set(id, {
    placement,
    force: !!options.force,
    remindAt: options.remindAt ?? null,
    toast: toastId,
    onSent: options.onSent,
    timer: setTimeout(() => void deliver(id), seconds * 1000),
  })
}

export function undo(id: string) {
  const item = cancel(id)
  if (!item) return
  if (item.remindAt) savedReminders.set(id, item.remindAt)
  restoreDraft(item.placement)
  toast('Sending undone')
}

function cancel(id: string) {
  const item = pending.get(id)
  if (!item) return null
  clearTimeout(item.timer)
  pending.delete(id)
  toast.dismiss(item.toast)
  return item
}

async function deliver(id: string) {
  const item = pending.get(id)
  if (!item) return
  pending.delete(id)
  toast.update(item.toast, {
    title: 'Sending…',
    type: 'loading',
    action: undefined,
  })
  try {
    await api('send', {
      id,
      force: item.force,
      ...(item.remindAt ? { remindAt: item.remindAt } : {}),
    })
    toast.dismiss(item.toast)
    toast(item.remindAt ? 'Message sent · reminder set' : 'Message sent', {
      type: 'success',
    })
    item.onSent?.()
  } catch (e) {
    toast.dismiss(item.toast)
    const message = (e as Error).message
    const flagged =
      e instanceof ApiError &&
      e.status === 409 &&
      Array.isArray(e.data.warnings)
    failures.set(id, { message, flagged })
    if (item.remindAt) savedReminders.set(id, item.remindAt)
    restoreDraft(item.placement)
    // What the apps said is in the message, which just opened again.
    if (flagged) toast('Not sent yet. Your apps want you to check something.')
    else toast('Not sent. ' + message, { type: 'error' })
  }
}

if (typeof window !== 'undefined') {
  // Opening a waiting draft again (from Drafts, say) keeps it, like Undo.
  watchOpen(() => {
    for (const id of [...pending.keys()]) if (isOpen(id)) cancel(id)
  })
  // A closing tab sends what's waiting now; keepalive lets the request finish.
  addEventListener('pagehide', () => {
    for (const [id, item] of [...pending]) {
      clearTimeout(item.timer)
      pending.delete(id)
      void fetch('/api/send', {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          'X-Powerbox-Tab': tabId(),
        },
        body: JSON.stringify({
          id,
          force: item.force,
          ...(item.remindAt ? { remindAt: item.remindAt } : {}),
        }),
      }).catch(() => {})
    }
  })
}
