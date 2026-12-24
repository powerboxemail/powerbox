import { useRouter } from '@tanstack/react-router'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import { useState } from 'react'
import type { Card, CardAction, Outcome, Writes, Writing } from '../apps-model'
import { api } from '../mail-api'
import { CardView, OutcomeList, readable } from './app-cards'
import { refreshPlaces } from './app-places'
import { appChanged } from './app-widgets'
import { toast } from './toast'

type Result = {
  cards: Card[]
  outcomes: Outcome[]
  writes: Writes | null
  error: string | null
}

/** Whether a card says so little that a toast is enough. */
const brief = (c: Card) =>
  !c.table &&
  !c.fields &&
  !c.stats &&
  !c.download &&
  !c.copy &&
  !c.actions &&
  !c.view &&
  (c.body?.length ?? 0) < 120

/**
 * Runs an app's commands from its page or its cards. A plain "done" is a
 * toast; anything to read or save opens in `dialog`, which the caller draws.
 */
export function useAppRun() {
  const router = useRouter()
  const [result, setResult] = useState<(Result & { title: string }) | null>(
    null,
  )
  /** Returns false when it didn't work; the person has been told why. */
  const run = async (
    app: string,
    title: string,
    command: string,
    {
      onWrites,
      ...options
    }: {
      args?: CardAction['args']
      messageId?: string
      /** The message being written, for a command that works on it. */
      draft?: Writing
      onWrites?: (writes: Writes) => void
    } = {},
  ) => {
    try {
      const r = await api<Result>('app/command', {
        id: app,
        command,
        ...options,
      })
      const failed =
        r.error ??
        r.outcomes.find((o) => o.status === 'failed' || o.status === 'blocked')
          ?.detail
      const [card] = r.cards
      if (failed) toast(failed, { type: 'error' })
      else if (card && r.cards.length === 1 && brief(card))
        toast(readable(card.title + (card.body ? '. ' + card.body : '')), {
          type: 'success',
        })
      else if (card) setResult({ title, ...r })
      // A button in a card shows what it did by changing the card.
      else if (!options.args && !r.writes)
        toast(r.outcomes.length ? 'Done' : 'Nothing to do', { type: 'success' })
      if (r.writes && !failed) onWrites?.(r.writes)
      void refreshPlaces()
      // Before the button is ready again, so what it changed has changed.
      await appChanged(app)
      // Labels, notes and drafts show elsewhere on the screen.
      if (r.outcomes.some((o) => !['write', 'subject'].includes(o.type)))
        void router.invalidate()
      return !failed
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
      return false
    }
  }
  const dialog = (
    <Dialog open={!!result} onOpenChange={(open) => !open && setResult(null)}>
      <DialogBackdrop className="backdrop" />
      <DialogContent className="dialog">
        <DialogTitle>{result?.title}</DialogTitle>
        {result?.cards.map((c, i) => (
          <CardView key={i} card={c} />
        ))}
        {!!result?.outcomes.length && (
          <OutcomeList outcomes={result.outcomes} />
        )}
        <div className="dialogActions">
          <DialogClose className="primary">Done</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  )
  return { run, dialog }
}
