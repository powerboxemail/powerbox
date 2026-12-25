import { Button } from '@ui-sdk/react/button'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Info,
  ShieldAlert,
  X,
} from 'lucide-react'
import type { Card, Note, Outcome, Tone } from '../apps-model'

const TONE_ICON: Record<Tone, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: ShieldAlert,
}

function download(file: NonNullable<Card['download']>) {
  const url = URL.createObjectURL(
    new Blob([file.content], { type: file.type || 'text/plain' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function CardView({ card }: { card: Card }) {
  const Icon = TONE_ICON[card.tone ?? 'info']
  return (
    <div className="appCard" data-tone={card.tone ?? 'info'}>
      <div className="appCardHead">
        <Icon size={16} aria-hidden="true" />
        <b>{card.title}</b>
      </div>
      {card.body && <p className="appCardBody">{card.body}</p>}
      {!!card.fields?.length && (
        <dl className="appCardFields">
          {card.fields.map((f, i) => (
            <div key={f.label + i}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {card.download && (
        <Button className="small" onClick={() => download(card.download!)}>
          <Download size={15} /> {card.download.name}
        </Button>
      )}
    </div>
  )
}

export function NoteBanner({
  note,
  onDismiss,
}: {
  note: Note
  onDismiss?: () => void
}) {
  const Icon = TONE_ICON[note.tone]
  return (
    <div
      className="appNote"
      data-tone={note.tone}
      role={note.tone === 'danger' ? 'alert' : undefined}
    >
      <Icon size={17} aria-hidden="true" />
      <div>
        <b>{note.title}</b>
        {note.body && <p>{note.body}</p>}
        <small>{note.appName}</small>
      </div>
      {onDismiss && (
        <Button
          className="ghost icon small"
          aria-label={`Dismiss note from ${note.appName}`}
          onClick={onDismiss}
        >
          <X size={15} />
        </Button>
      )}
    </div>
  )
}

/** Warnings, which are never the ones left out when only some labels fit. */
const WARNING_LABELS = ['suspicious', 'leaked alias']

/** One label and how many more there are: a list row has room for no more. */
export function RowLabels({ labels }: { labels: string[] }) {
  if (!labels.length) return null
  const shown =
    labels.find((l) => WARNING_LABELS.includes(l.toLowerCase())) ?? labels[0]!
  const more = labels.filter((l) => l !== shown)
  return (
    <span className="labelChips" title={labels.join(', ')}>
      <span className="labelChip" data-label={shown.toLowerCase()}>
        {shown}
      </span>
      {more.length > 0 && (
        <span
          className="labelChip labelMore"
          role="img"
          aria-label={'Also ' + more.join(', ')}
        >
          +{more.length}
        </span>
      )}
    </span>
  )
}

export function LabelChips({
  labels,
  onRemove,
}: {
  labels: string[]
  onRemove?: (label: string) => void
}) {
  if (!labels.length) return null
  return (
    <span className="labelChips">
      {labels.map((l) => (
        <span key={l} className="labelChip" data-label={l.toLowerCase()}>
          {l}
          {onRemove && (
            <Button
              className="chipRemove"
              aria-label={`Remove label ${l}`}
              onClick={() => onRemove(l)}
            >
              <X size={11} />
            </Button>
          )}
        </span>
      ))}
    </span>
  )
}

export const STATUS_TEXT: Record<Outcome['status'], string> = {
  applied: 'Done',
  'dry-run': 'Would do',
  downgraded: 'Drafted instead',
  blocked: 'Refused',
  failed: 'Failed',
  undone: 'Undone',
}

export function OutcomeList({ outcomes }: { outcomes: Outcome[] }) {
  if (!outcomes.length) return <p className="hint">No changes.</p>
  return (
    <ul className="outcomes">
      {outcomes.map((o, i) => (
        <li key={i} data-status={o.status}>
          <span
            className="status"
            data-state={
              o.status === 'blocked' || o.status === 'failed'
                ? 'action'
                : 'ready'
            }
          >
            {STATUS_TEXT[o.status]}
          </span>
          <span>{o.detail}</span>
        </li>
      ))}
    </ul>
  )
}
