import type { Draft } from '../model'
import { api, ApiError } from '../mail-api'
import { closeDraft, restoreDraft, type Placement } from './compose-store'
import { whenLabel } from './mail-actions'
import { toast } from './toast'

/** An app's check flagged the message; it can be scheduled anyway. */
export const isFlagged = (e: unknown) =>
  e instanceof ApiError && e.status === 409 && Array.isArray(e.data.warnings)

/**
 * Sets a saved draft to go out at `at` and closes it. Undo puts it back where
 * it was, as a draft. Throws with the reason when it can't be scheduled, and
 * leaves the draft open.
 */
export async function scheduleSend(
  placement: Placement,
  at: number,
  options: { version?: number; force?: boolean; changed: () => void },
) {
  const { id } = placement
  const done = await api<{ at: number }>('schedule', {
    id,
    at,
    version: options.version,
    force: options.force,
  })
  closeDraft(id)
  options.changed()
  const shown = toast('Scheduled for ' + whenLabel(done.at), {
    type: 'success',
    duration: 8000,
    action: {
      label: 'Undo',
      onAction: () => {
        toast.dismiss(shown)
        void cancelSchedule(id).then(
          () => {
            restoreDraft(placement)
            options.changed()
          },
          (e: Error) => toast(e.message, { type: 'error' }),
        )
      },
    },
  })
}

/** Makes a scheduled message an ordinary draft again. */
export const cancelSchedule = (id: string) =>
  api<Draft>('schedule/cancel', { id })
