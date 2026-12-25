import { Link } from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@ui-sdk/react/alert-dialog'
import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Input } from '@ui-sdk/react/input'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Info,
  ShieldAlert,
  X,
} from 'lucide-react'
import { useId, useState } from 'react'
import type {
  AppChip,
  AppHome,
  Card,
  CardAction,
  CardItem,
  CardTable,
  Note,
  Outcome,
  Tone,
} from '../apps-model'
import { usePlaces, usePlacesKnown } from './app-places'
import { AppView } from './app-view'
import { toast } from './toast'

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

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      className="small"
      aria-label={'Copy ' + value}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
        } catch {
          toast('Couldn’t copy. Select the text to copy it.', { type: 'error' })
          return
        }
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      }}
    >
      <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
    </Button>
  )
}

/** Runs a card's button: one of the app's own commands. */
export type RunAction = (action: CardAction) => Promise<void>

function ActionButton({
  action,
  about,
  className = 'small',
  onRun,
}: {
  action: CardAction
  /** Tells buttons in a table apart, for people who can't see the row. */
  about?: string
  className?: string
  onRun: RunAction
}) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const start = async () => {
    setBusy(true)
    await onRun(action).finally(() => setBusy(false))
  }
  const danger = action.tone === 'danger'
  return (
    <>
      <Button
        className={className + (danger ? ' danger' : '')}
        aria-label={about ? `${action.label}: ${about}` : undefined}
        disabled={busy}
        onClick={() => (action.confirm ? setAsking(true) : void start())}
      >
        {action.label}
      </Button>
      {action.confirm && (
        <ConfirmAction
          action={action}
          open={asking}
          onClose={(yes) => {
            setAsking(false)
            if (yes) void start()
          }}
        />
      )}
    </>
  )
}

/** Asks what the app wants asked before one of its commands runs. */
export function ConfirmAction({
  action,
  open,
  onClose,
}: {
  action: CardAction
  open: boolean
  onClose: (confirmed: boolean) => void
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next, details) => {
        if (!next) onClose(details.returnValue === 'confirm')
      }}
    >
      <AlertDialogBackdrop className="backdrop" />
      <AlertDialogContent className="dialog">
        <AlertDialogTitle>{action.label}?</AlertDialogTitle>
        <AlertDialogDescription>{action.confirm}</AlertDialogDescription>
        <div className="dialogActions">
          <AlertDialogClose className="ghost">Cancel</AlertDialogClose>
          <AlertDialogClose
            value="confirm"
            className={
              action.tone === 'danger' ? 'primary dangerFill' : 'primary'
            }
          >
            {action.label}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

const FOLDERS = ['sent', 'archive', 'quarantine', 'trash']
/** Where a message an app points to opens. */
export const messageRoute = (link: AppHome['links'][string]) => ({
  folder: FOLDERS.includes(link.folder) ? link.folder : 'inbox',
  thread: link.threadId,
})

/**
 * Apps write dates as 2026-12-24, which sorts and stores well. People get
 * their own way of writing them.
 */
export const readable = (text: string) =>
  text.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y, m, d) =>
    new Date(+y, +m - 1, +d)
      .toLocaleDateString([], {
        day: 'numeric',
        month: 'short',
        ...(+y === new Date().getFullYear() ? {} : { year: 'numeric' }),
      })
      // Kept on one line.
      .replaceAll(' ', '\u00a0'),
  )

/** Rows at first; “Show all” brings the rest. */
const ROWS = 10

function TableView({
  table,
  label,
  links,
  onRun,
}: {
  table: CardTable
  label: string
  links?: AppHome['links']
  onRun?: RunAction
}) {
  const [all, setAll] = useState(false)
  if (!table.rows.length)
    return table.empty ? <p className="hint">{table.empty}</p> : null
  const rows = all ? table.rows : table.rows.slice(0, ROWS)
  const actions = !!onRun && table.rows.some((r) => r.actions?.length)
  const [first] = table.columns
  return (
    <>
      <div className="appTable">
        <table aria-label={label}>
          <thead>
            <tr>
              {table.columns.map((c) => (
                <th key={c.key} scope="col" data-align={c.align}>
                  {c.label}
                </th>
              ))}
              {actions && (
                <th>
                  <span className="visuallyHidden">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const link = r.messageId ? links?.[r.messageId] : undefined
              // The longest cell reads best as the link to the message.
              const open =
                table.columns.find((c) =>
                  ['subject', 'question', 'description', 'latest'].includes(
                    c.key,
                  ),
                ) ?? first
              return (
                <tr key={(r.messageId ?? '') + i}>
                  {table.columns.map((c) => (
                    <td
                      key={c.key}
                      data-align={c.align}
                      data-label={c.label}
                      data-main={c === open || undefined}
                    >
                      {link && c === open && r.cells[c.key] ? (
                        <MessageLink link={link}>{r.cells[c.key]}</MessageLink>
                      ) : (
                        readable(r.cells[c.key] ?? '')
                      )}
                    </td>
                  ))}
                  {actions && (
                    <td className="appTableActions">
                      <div>
                        {r.actions?.map((a) => (
                          <ActionButton
                            key={a.label}
                            action={a}
                            about={r.cells[open.key] || r.cells[first.key]}
                            className="ghost small"
                            onRun={onRun}
                          />
                        ))}
                      </div>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {table.rows.length > rows.length && (
        <div>
          <Button className="ghost small" onClick={() => setAll(true)}>
            Show all {table.rows.length}
          </Button>
        </div>
      )}
    </>
  )
}

function MessageLink({
  link,
  children,
}: {
  link: AppHome['links'][string]
  children: string
}) {
  return (
    <Link
      to="/mail/$folder/$thread"
      params={messageRoute(link)}
      className="link"
    >
      {children}
    </Link>
  )
}

function ListItem({
  item,
  links,
  onRun,
}: {
  item: CardItem
  links?: AppHome['links']
  onRun?: RunAction
}) {
  const id = useId()
  const link = item.messageId ? links?.[item.messageId] : undefined
  const { check } = item
  // Ticked at once; what the app answers settles it.
  const [ticking, setTicking] = useState<boolean | null>(null)
  const done = ticking ?? check?.done
  // The end of the line is the button's; the tag then starts the detail.
  const acts = !!onRun && !!item.actions?.length
  const tag = item.tag && (
    <span className="appTag" data-tone={item.tag.tone}>
      {readable(item.tag.label)}
    </span>
  )
  return (
    <li data-done={done || undefined}>
      {check && (
        <Checkbox
          checked={done}
          disabled={!onRun || ticking !== null}
          aria-labelledby={id}
          onCheckedChange={(on) => {
            setTicking(on === true)
            void onRun?.({
              label: item.title,
              command: check.command,
              args: check.args,
            }).finally(() => setTicking(null))
          }}
        >
          <CheckboxIndicator aria-hidden="true">
            <Check size={13} strokeWidth={3} />
          </CheckboxIndicator>
        </Checkbox>
      )}
      <div className="appListMain">
        <span className="appListTitle" id={id}>
          {link ? (
            <MessageLink link={link}>{item.title}</MessageLink>
          ) : (
            readable(item.title)
          )}
        </span>
        {(item.detail || (tag && acts)) && (
          <small>
            {acts && tag}
            {readable(item.detail ?? '')}
          </small>
        )}
      </div>
      {!acts && tag}
      {onRun &&
        item.actions?.map((a) => (
          <ActionButton
            key={a.label}
            action={a}
            about={item.title}
            onRun={onRun}
          />
        ))}
    </li>
  )
}

function ListView({
  list,
  label,
  most,
  links,
  onRun,
}: {
  list: NonNullable<Card['list']>
  label: string
  /** How many lines show before “Show all”. */
  most: number
  links?: AppHome['links']
  onRun?: RunAction
}) {
  const [all, setAll] = useState(false)
  if (!list.items.length)
    return list.empty ? <p className="hint">{list.empty}</p> : null
  const items = all ? list.items : list.items.slice(0, most)
  return (
    <>
      <ul className="appLines" aria-label={label}>
        {items.map((item, i) => (
          <ListItem
            // Its own id when it has one, so ticking a line doesn't tick its neighbor.
            key={JSON.stringify(item.check?.args?.id ?? item.messageId ?? i)}
            item={item}
            links={links}
            onRun={onRun}
          />
        ))}
      </ul>
      {list.items.length > items.length && (
        <div>
          <Button className="ghost small" onClick={() => setAll(true)}>
            Show all {list.items.length}
          </Button>
        </div>
      )}
    </>
  )
}

/** One measure over time. The newest bar is the one that's still growing. */
function Bars({
  bars,
  label,
}: {
  bars: NonNullable<Card['bars']>
  label: string
}) {
  const most = Math.max(...bars.map((b) => b.value), 0)
  if (!bars.length) return null
  return (
    <ul className="appBars" aria-label={label}>
      {bars.map((b, i) => (
        <li key={b.label + i} data-now={i === bars.length - 1 || undefined}>
          <span className="appBarValue">
            {b.text ?? b.value.toLocaleString()}
          </span>
          <span className="appBarTrack" aria-hidden="true">
            <span
              style={{ height: most ? `${(b.value / most) * 100}%` : 0 }}
              data-zero={!b.value || undefined}
            />
          </span>
          <span className="appBarLabel">{b.label}</span>
        </li>
      ))}
    </ul>
  )
}

function Ask({
  ask,
  onRun,
}: {
  ask: NonNullable<Card['ask']>
  onRun: RunAction
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="appAsk"
      onSubmit={async (e) => {
        e.preventDefault()
        const typed = text.trim()
        if (!typed || busy) return
        setBusy(true)
        // Free for the next one right away.
        setText('')
        await onRun({
          label: ask.label,
          command: ask.command,
          args: { ...ask.args, text: typed },
        }).finally(() => setBusy(false))
      }}
    >
      <Input
        aria-label={ask.label}
        placeholder={ask.placeholder}
        value={text}
        onValueChange={setText}
        maxLength={1000}
        autoComplete="off"
      />
      <Button type="submit" className="small" disabled={!text.trim() || busy}>
        {ask.button ?? 'Add'}
      </Button>
    </form>
  )
}

/** Everything in a card below its title, in a message or on an app's page. */
export function CardParts({
  card,
  links,
  most = 20,
  onRun,
}: {
  card: Card
  /** How many lines of a list show at first. */
  most?: number
  links?: AppHome['links']
  onRun?: RunAction
}) {
  return (
    <>
      {card.body && <p className="appCardBody">{readable(card.body)}</p>}
      {!!card.stats?.length && (
        <dl className="appStats">
          {card.stats.map((s) => (
            <div key={s.label}>
              <dt>{s.label}</dt>
              <dd>{s.value}</dd>
              {s.hint && <dd className="statHint">{s.hint}</dd>}
            </div>
          ))}
        </dl>
      )}
      {!!card.fields?.length && (
        <dl className="appCardFields">
          {card.fields.map((f, i) => (
            <div key={f.label + i}>
              <dt>{f.label}</dt>
              <dd>{readable(f.value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {!!card.bars?.length && <Bars bars={card.bars} label={card.title} />}
      {card.view && (
        <AppView
          html={card.view.html}
          title={card.title}
          links={links}
          onRun={onRun}
        />
      )}
      {card.list && (
        <ListView
          list={card.list}
          label={card.title}
          most={most}
          links={links}
          onRun={onRun}
        />
      )}
      {card.ask && onRun && <Ask ask={card.ask} onRun={onRun} />}
      {card.table && (
        <TableView
          table={card.table}
          label={card.title}
          links={links}
          onRun={onRun}
        />
      )}
      {(card.copy || card.download || (onRun && !!card.actions?.length)) && (
        <div className="commandButtons">
          {card.copy && <CopyButton value={card.copy} />}
          {card.download && (
            <Button className="small" onClick={() => download(card.download!)}>
              <Download size={15} /> {card.download.name}
            </Button>
          )}
          {onRun &&
            card.actions?.map((a) => (
              <ActionButton key={a.label} action={a} onRun={onRun} />
            ))}
        </div>
      )}
    </>
  )
}

export function CardView({
  card,
  links,
  onRun,
}: {
  card: Card
  links?: AppHome['links']
  onRun?: RunAction
}) {
  const Icon = TONE_ICON[card.tone ?? 'info']
  return (
    <div className="appCard" data-tone={card.tone ?? 'info'}>
      <div className="appCardHead">
        <Icon size={16} aria-hidden="true" />
        <b>{readable(card.title)}</b>
      </div>
      <CardParts card={card} links={links} onRun={onRun} />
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

/** More than this on one message is noise. */
const MOST_CHIPS = 3

/** What apps say about a message, in the list. Apps you hid there say nothing. */
export function AppChips({ chips }: { chips: AppChip[] }) {
  const { inbox } = usePlaces()
  const known = usePlacesKnown()
  const shown = chips.flatMap((c) => {
    const app = inbox.find((a) => a.id === c.app)
    return known && (!app || app.hidden) ? [] : [{ ...c, name: app?.name }]
  })
  if (!shown.length) return null
  return shown.slice(0, MOST_CHIPS).map((c) => (
    <span
      key={c.app}
      className="appTag"
      data-tone={c.tone ?? undefined}
      title={c.name && 'From ' + c.name}
    >
      {readable(c.text)}
    </span>
  ))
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

/** `plain` is for trying an app: each line already says “Would …”. */
export function OutcomeList({
  outcomes,
  plain,
}: {
  outcomes: Outcome[]
  plain?: boolean
}) {
  if (!outcomes.length) return <p className="hint">No changes.</p>
  return (
    <ul className="outcomes">
      {outcomes.map((o, i) => (
        <li key={i} data-status={o.status}>
          {!(plain && o.status === 'dry-run') && (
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
          )}
          <span>{o.detail}</span>
        </li>
      ))}
    </ul>
  )
}
