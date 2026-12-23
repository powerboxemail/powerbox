import { Button } from '@ui-sdk/react/button'
import { CalendarClock, CircleAlert, PenLine, Send } from 'lucide-react'
import { useEffect } from 'react'
import type { Draft } from '../model'
import { cleanHtml } from './editor'
import { exactTime } from './mail-actions'

/**
 * A scheduled message in the composer: what will go out and when. It can't be
 * typed in, so what's sent is always what was scheduled; Edit cancels the
 * schedule and makes it a draft again.
 */
export function ScheduledPanel({
  draft,
  unsaved,
  busy,
  error,
  onEdit,
  onSend,
  onChangeTime,
  onRefresh,
  children,
}: {
  draft: Draft
  /** It was scheduled in another window while this one had changes. */
  unsaved: boolean
  busy: boolean
  error: string
  onEdit: () => void
  onSend: () => void
  onChangeTime: () => void
  /** Looks at the server again: it may have gone out. */
  onRefresh: () => void
  children?: React.ReactNode
}) {
  const { at, state, error: reason } = draft.scheduled!
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible') return
      if (state === 'sending' || (state === 'scheduled' && Date.now() > at))
        onRefresh()
    }
    const timer = setInterval(check, 5000)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  })
  const line = (label: string, value: string) =>
    value && (
      <div className="composeLine">
        <span>{label}</span>
        <p>{value}</p>
      </div>
    )
  const failed = state === 'failed'
  return (
    <div className="composeForm scheduledPanel">
      <div
        className={failed ? 'notice warn' : 'notice'}
        role={failed ? 'alert' : 'status'}
      >
        <p>
          {failed ? (
            <CircleAlert size={16} aria-hidden="true" />
          ) : (
            <CalendarClock size={16} aria-hidden="true" />
          )}
          <span>
            <b>
              {failed
                ? 'This message wasn’t sent.'
                : state === 'sending'
                  ? 'Being sent now…'
                  : `Goes out ${exactTime(at)}.`}
            </b>
            {reason && ' ' + reason}
            {unsaved &&
              ' It was scheduled in another window, without your latest changes here. Choose Edit to keep them.'}
          </span>
        </p>
      </div>
      <div className="composeFields">
        {line('From', draft.from)}
        {line('To', draft.to)}
        {line('Cc', draft.cc)}
        {line('Bcc', draft.bcc)}
        {line('Subject', draft.subject || '(No subject)')}
      </div>
      <div
        className="editorBody"
        tabIndex={0}
        role="region"
        aria-label="Message"
        // Cleaned the way the editor cleans what it loads.
        dangerouslySetInnerHTML={{ __html: cleanHtml(draft.html, false) }}
      />
      {children}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {state !== 'sending' && (
        <div className="composeActions">
          <footer className="composeFoot">
            <Button className="primary" disabled={busy} onClick={onEdit}>
              <PenLine size={16} /> Edit
            </Button>
            <Button className="ghost" disabled={busy} onClick={onChangeTime}>
              <CalendarClock size={16} />{' '}
              {failed ? 'Reschedule' : 'Change time'}
            </Button>
            <span className="grow" />
            <Button
              className="ghost"
              disabled={busy}
              onClick={onSend}
              data-agent-confirm="Send this email now"
            >
              <Send size={16} /> Send now
            </Button>
          </footer>
        </div>
      )}
    </div>
  )
}
