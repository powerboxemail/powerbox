import { Link, useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import {
  Combobox,
  ComboboxChip,
  ComboboxChipRemove,
  ComboboxChips,
  ComboboxContent,
  ComboboxCreate,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxList,
  ComboboxValue,
} from '@ui-sdk/react/combobox'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  NumberInput,
  NumberInputControl,
  NumberInputDecrement,
  NumberInputGroup,
  NumberInputIncrement,
} from '@ui-sdk/react/number-input'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { Textarea } from '@ui-sdk/react/textarea'
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Info,
  Minus,
  Plus,
  ShieldAlert,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { api } from '../mail-api'
import type { Session } from '../model'
import {
  modesFor,
  modeText,
  PERMISSION_GROUPS,
  permissionText,
  type Card,
  type Mode,
  type Note,
  type Notification,
  type Outcome,
  type Permission,
  type ReplayItem,
  type SettingField,
  type Tone,
} from '../apps-model'
import { ago, domainOf } from './data'
import { setCounts, useCounts } from './counts'

export function ModePicker({
  value,
  onChange,
  app,
  disabled,
  label = 'Mode',
}: {
  value: Mode
  onChange: (mode: Mode) => void
  /** The app, so it offers only the modes that mean something for it. */
  app: Parameters<typeof modesFor>[0]
  disabled?: boolean
  label?: string
}) {
  const modes = modesFor(app)
  // A mode this app no longer offers (an old Draft, say) still shows as chosen.
  const shown = modes.includes(value) ? modes : [...modes, value]
  return (
    <Field className="settingRow stacked">
      <FieldLabel>{label}</FieldLabel>
      <SegmentedControl
        value={value}
        disabled={disabled}
        onValueChange={(next) => next && onChange(next as Mode)}
        className="modePicker"
      >
        <SegmentedControlIndicator />
        {shown.map((m) => (
          <SegmentedControlItem
            key={m}
            value={m}
            data-agent-confirm={
              m === 'autopilot' && (app.requested ?? app.permissions ?? []).includes('mail.send')
                ? 'Lets the app act and send replies on its own'
                : undefined
            }
          >
            {modeText(m, app).label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <FieldDescription>{modeText(value, app).detail}</FieldDescription>
    </Field>
  )
}

/**
 * What an app may do, grouped from looking to acting for you. Each permission
 * is a switch; the ones that let it send are marked, and turning one off says
 * what stops working.
 */
export function PermissionPicker({
  requested,
  granted,
  onChange,
  disabled,
}: {
  requested: Permission[]
  granted: Permission[]
  onChange: (granted: Permission[]) => void
  disabled?: boolean
}) {
  const id = useId()
  if (!requested.length)
    return <p className="hint">This app doesn’t need any permissions.</p>
  return (
    <div className="grantGroups">
      {PERMISSION_GROUPS.map((group) => {
        const items = requested.filter((p) => (permissionText(p).group ?? 'act') === group.id)
        if (!items.length) return null
        return (
          <section key={group.id} className="grantGroup" aria-labelledby={id + group.id}>
            <h3 id={id + group.id}>{group.label}</h3>
            <ul className="grantList">
              {items.map((p) => {
                const text = permissionText(p)
                const on = granted.includes(p)
                return (
                  <li key={p} data-risky={text.risky || undefined} data-off={!on || undefined}>
                    <Field className="grantRow">
                      <div className="grantText">
                        <div className="grantName">
                          <FieldLabel>{text.label}</FieldLabel>
                          {text.risky && (
                            <em className="pill" data-tone="warn">
                              Acts for you
                            </em>
                          )}
                        </div>
                        <FieldDescription id={id + p}>
                          {on ? text.detail : 'Off: parts of the app that need this won’t work.'}
                        </FieldDescription>
                      </div>
                      <Switch
                        checked={on}
                        disabled={disabled}
                        aria-describedby={id + p}
                        onCheckedChange={(checked) =>
                          onChange(checked ? [...granted, p] : granted.filter((g) => g !== p))
                        }
                      >
                        <SwitchThumb />
                      </Switch>
                    </Field>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

/**
 * A list of short strings as chips: type and press Enter to add one,
 * Backspace or its x to remove it.
 */
export function ChipList({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string[]
  onChange: (value: string[]) => void
  placeholder?: string
  /** Names the field for each chip's remove button. */
  label: string
}) {
  const add = (raw: string) => {
    const items = raw
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const next = [...value]
    for (const item of items) if (!next.includes(item)) next.push(item)
    onChange(next)
  }
  return (
    <Combobox multiple value={value} onValueChange={(next) => onChange(next as string[])}>
      <ComboboxChips className="chipList">
        <ComboboxValue>
          {(state) =>
            (state.value as string[]).map((item) => (
              <ComboboxChip key={item} value={item} className="chip">
                {item}
                <ComboboxChipRemove aria-label={`Remove ${item} from ${label}`}>
                  <X size={13} aria-hidden="true" />
                </ComboboxChipRemove>
              </ComboboxChip>
            ))
          }
        </ComboboxValue>
        <ComboboxInput placeholder={value.length ? 'Add another…' : placeholder} />
      </ComboboxChips>
      <ComboboxContent className="menu selectContent">
        <ComboboxList>
          {value.map((item) => (
            <ComboboxItem key={item} value={item}>
              {item}
              <ComboboxItemIndicator>
                <Check size={15} aria-hidden="true" />
              </ComboboxItemIndicator>
            </ComboboxItem>
          ))}
          <ComboboxCreate minLength={1} onCreate={(query) => add(query)}>
            {(state) => (
              <>
                <Plus size={15} aria-hidden="true" /> Add “{state.query}”
              </>
            )}
          </ComboboxCreate>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}

/**
 * Saves changes on its own: at once for switches and choices, after a
 * pause for typing. `status` says where it stands, for SaveStatus.
 */
export function useAutosave<T>(save: (value: T) => Promise<unknown>, delay = 700) {
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef(save)
  latest.current = save
  const run = useCallback(async (value: T) => {
    setStatus('saving')
    try {
      await latest.current(value)
      setStatus('saved')
      setError(null)
    } catch (e) {
      setStatus('failed')
      setError((e as Error).message)
    }
  }, [])
  const queue = useCallback(
    (value: T, now = false) => {
      if (timer.current) clearTimeout(timer.current)
      if (now) void run(value)
      else {
        setStatus('saving')
        timer.current = setTimeout(() => void run(value), delay)
      }
    },
    [run, delay],
  )
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), [])
  return { status, error, queue }
}

/** Where autosaving stands, in a few words. */
export function SaveStatus({ status, error }: { status: 'idle' | 'saving' | 'saved' | 'failed'; error: string | null }) {
  if (status === 'idle') return null
  return (
    <p className="saveStatus" data-status={status} role="status" aria-live="polite">
      {status === 'saving' ? (
        'Saving…'
      ) : status === 'saved' ? (
        <>
          <Check size={14} aria-hidden="true" /> Saved
        </>
      ) : (
        <>
          <AlertTriangle size={14} aria-hidden="true" /> Not saved: {error}
        </>
      )}
    </p>
  )
}

/** Which addresses an app handles: all, whole domains or single addresses. */
export function AddressPicker({
  session,
  value,
  onChange,
}: {
  session: Session
  value: string[]
  onChange: (value: string[]) => void
}) {
  const all = value.includes('*')
  const toggle = (item: string, on: boolean) => {
    const next = on ? [...value.filter((v) => v !== '*'), item] : value.filter((v) => v !== item)
    onChange(next.length ? next : ['*'])
  }
  return (
    <div className="addressPicker">
      <label className="choice">
        <Checkbox
          checked={all}
          onCheckedChange={(checked) => onChange(checked === true ? ['*'] : session.addresses.slice(0, 1))}
        >
          <CheckboxIndicator aria-hidden="true">
            <Check size={13} strokeWidth={3} />
          </CheckboxIndicator>
        </Checkbox>
        All addresses, including ones you add later
      </label>
      {!all &&
        session.domains.map((d) => {
          const domainOn = value.includes('@' + d.name)
          return (
            <div key={d.name} className="addressGroup">
              <label className="choice">
                <Checkbox checked={domainOn} onCheckedChange={(c) => toggle('@' + d.name, c === true)}>
                  <CheckboxIndicator aria-hidden="true">
                    <Check size={13} strokeWidth={3} />
                  </CheckboxIndicator>
                </Checkbox>
                Everything at {d.name}
              </label>
              {!domainOn &&
                session.addresses
                  .filter((a) => domainOf(a) === d.name)
                  .map((a) => (
                    <label key={a} className="choice sub">
                      <Checkbox checked={value.includes(a)} onCheckedChange={(c) => toggle(a, c === true)}>
                        <CheckboxIndicator aria-hidden="true">
                          <Check size={13} strokeWidth={3} />
                        </CheckboxIndicator>
                      </Checkbox>
                      {a}
                    </label>
                  ))}
            </div>
          )
        })}
    </div>
  )
}

export const scopeText = (scope: string[]) =>
  scope.includes('*') ? 'All addresses' : scope.map((s) => (s.startsWith('@') ? s.slice(1) : s)).join(', ')

export function StringSelect({
  value,
  onChange,
  items,
  placeholder,
}: {
  value: string | null
  onChange: (value: string) => void
  items: { value: string; label: string }[]
  placeholder?: string
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => typeof next === 'string' && onChange(next)}
      placeholder={placeholder}
      items={items}
    >
      <SelectTrigger className="selectTrigger">
        <SelectValue />
        <ChevronDown size={16} aria-hidden="true" />
      </SelectTrigger>
      <SelectContent className="menu selectContent">
        {items.map((i) => (
          <SelectItem key={i.value} value={i.value}>
            <SelectItemIndicator>
              <Check size={15} />
            </SelectItemIndicator>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const hourLabel = (h: number) =>
  new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

export function SettingInput({
  field,
  value,
  onChange,
  session,
}: {
  field: SettingField
  value: unknown
  onChange: (value: unknown) => void
  session: Session
}) {
  const label = (
    <>
      <FieldLabel>
        {field.label}
        {field.required && <span aria-hidden="true"> *</span>}
      </FieldLabel>
      {field.description && <FieldDescription>{field.description}</FieldDescription>}
    </>
  )
  switch (field.type) {
    case 'boolean':
      return (
        <Field className="settingRow switchRow">
          <div>{label}</div>
          <Switch checked={value === true} onCheckedChange={(c) => onChange(c)}>
            <SwitchThumb />
          </Switch>
        </Field>
      )
    case 'list':
      return (
        <Field>
          {label}
          <ChipList
            label={field.label}
            value={Array.isArray(value) ? (value as string[]) : []}
            onChange={onChange}
            placeholder="Type one and press Enter"
          />
        </Field>
      )
    case 'textarea':
      return (
        <Field>
          {label}
          <Textarea value={String(value ?? '')} onValueChange={onChange} rows={5} required={field.required} />
        </Field>
      )
    case 'number':
      return (
        <Field>
          {label}
          <NumberInput
            value={typeof value === 'number' ? value : null}
            onValueChange={(v) => onChange(v)}
            className="numberInput"
          >
            <NumberInputGroup>
              <NumberInputDecrement aria-label="Decrease">
                <Minus size={15} />
              </NumberInputDecrement>
              <NumberInputControl />
              <NumberInputIncrement aria-label="Increase">
                <Plus size={15} />
              </NumberInputIncrement>
            </NumberInputGroup>
          </NumberInput>
        </Field>
      )
    case 'select':
      return (
        <Field>
          {label}
          <StringSelect
            value={value === null || value === undefined ? null : String(value)}
            onChange={onChange}
            items={field.options ?? []}
          />
        </Field>
      )
    case 'hour':
      return (
        <Field>
          {label}
          <StringSelect
            value={value === null || value === undefined ? null : String(value)}
            onChange={(v) => onChange(Number(v))}
            items={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourLabel(h) }))}
          />
        </Field>
      )
    case 'address':
      return (
        <Field>
          {label}
          <StringSelect
            value={(value as string) || null}
            onChange={onChange}
            placeholder="The first address this app handles"
            items={session.addresses.map((a) => ({ value: a, label: a }))}
          />
        </Field>
      )
    case 'secret':
      return (
        <Field>
          {label}
          <Input
            type="password"
            autoComplete="off"
            data-agent-secret=""
            value={String(value ?? '')}
            onValueChange={onChange}
            placeholder="Not set"
          />
        </Field>
      )
    default:
      return (
        <Field>
          {label}
          <Input value={String(value ?? '')} onValueChange={onChange} required={field.required} />
        </Field>
      )
  }
}

export function SettingsForm({
  fields,
  values,
  onChange,
  session,
}: {
  fields: SettingField[]
  values: Record<string, unknown>
  onChange: (values: Record<string, unknown>) => void
  session: Session
}) {
  if (!fields.length) return <p className="hint">This app has no settings.</p>
  return (
    <div className="settingsForm">
      {fields.map((f) => (
        <SettingInput
          key={f.key}
          field={f}
          value={values[f.key]}
          session={session}
          onChange={(v) => onChange({ ...values, [f.key]: v })}
        />
      ))}
    </div>
  )
}

/** Starting values for a settings form: each field's default. */
export const defaultsOf = (fields: SettingField[]) =>
  Object.fromEntries(fields.map((f) => [f.key, f.default ?? (f.type === 'boolean' ? false : f.type === 'list' ? [] : '')]))

const TONE_ICON: Record<Tone, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: ShieldAlert,
}

function download(file: NonNullable<Card['download']>) {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.type || 'text/plain' }))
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

export function NoteBanner({ note, onDismiss }: { note: Note; onDismiss?: () => void }) {
  const Icon = TONE_ICON[note.tone]
  return (
    <div className="appNote" data-tone={note.tone} role={note.tone === 'danger' ? 'alert' : undefined}>
      <Icon size={17} aria-hidden="true" />
      <div>
        <b>{note.title}</b>
        {note.body && <p>{note.body}</p>}
        <small>{note.appName}</small>
      </div>
      {onDismiss && (
        <Button className="ghost icon small" aria-label={`Dismiss note from ${note.appName}`} onClick={onDismiss}>
          <X size={15} />
        </Button>
      )}
    </div>
  )
}

export function LabelChips({ labels, onRemove }: { labels: string[]; onRemove?: (label: string) => void }) {
  if (!labels.length) return null
  return (
    <span className="labelChips">
      {labels.map((l) => (
        <span key={l} className="labelChip" data-label={l.toLowerCase()}>
          {l}
          {onRemove && (
            <Button className="chipRemove" aria-label={`Remove label ${l}`} onClick={() => onRemove(l)}>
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
          <span className="status" data-state={o.status === 'blocked' || o.status === 'failed' ? 'action' : 'ready'}>
            {STATUS_TEXT[o.status]}
          </span>
          <span>{o.detail}</span>
        </li>
      ))}
    </ul>
  )
}

export function ReplayResults({ items }: { items: ReplayItem[] }) {
  if (!items.length) return <p className="hint">No received mail to test on yet.</p>
  const acting = items.filter((i) => i.outcomes.length).length
  return (
    <div className="replay">
      <p className="hint">
        Would act on {acting} of {items.length} messages.
      </p>
      <ul>
        {items.map((i) => (
          <li key={i.messageId} data-quiet={!i.outcomes.length && !i.error ? '' : undefined}>
            <div className="replayHead">
              <b>{i.subject}</b>
              <small>
                {i.from} · {ago(i.at)} · {i.durationMs} ms
              </small>
            </div>
            {i.error ? <p className="error">{i.error}</p> : i.outcomes.length ? <OutcomeList outcomes={i.outcomes} /> : null}
            {i.logs.length > 0 && <pre className="logs">{i.logs.join('\n')}</pre>}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The bell in the sidebar: app notifications, newest first. */
export function Notifications() {
  const counts = useCounts()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Notification[] | null>(null)
  const unread = counts.notifications ?? 0
  useEffect(() => {
    if (!open) return
    let live = true
    api<{ items: Notification[] }>('notifications').then(
      (r) => live && setItems(r.items),
      () => live && setItems([]),
    )
    return () => {
      live = false
    }
  }, [open])
  const markAll = async () => {
    await api('notifications/read', {}).catch(() => {})
    setItems((list) => list?.map((n) => ({ ...n, read: true })) ?? null)
    setCounts({ ...counts, notifications: 0 })
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next && unread) void markAll()
      }}
    >
      <PopoverTrigger className="button ghost icon bell" aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'}>
        <Bell size={18} />
        {unread > 0 && <em className="count">{unread}</em>}
      </PopoverTrigger>
      <PopoverContent className="menu notifications">
        <div className="notificationsHead">
          <PopoverTitle>Notifications</PopoverTitle>
          <Link to="/apps" className="link" onClick={() => setOpen(false)}>
            Apps
          </Link>
        </div>
        {items === null ? (
          <p className="hint">Loading…</p>
        ) : items.length ? (
          <ul>
            {items.map((n) => (
              <li key={n.id} data-unread={!n.read || undefined}>
                <Button
                  className="notification"
                  disabled={!n.threadId}
                  onClick={() => {
                    setOpen(false)
                    if (n.threadId)
                      void navigate({
                        to: '/mail/$folder/$thread',
                        params: { folder: n.folder === 'sent' || n.folder === 'archive' || n.folder === 'quarantine' ? n.folder : 'inbox', thread: n.threadId },
                      })
                  }}
                >
                  <b>{n.title}</b>
                  {n.body && <span>{n.body}</span>}
                  <small>
                    {n.appName} · {ago(n.at)}
                  </small>
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">Nothing yet. Apps you install can notify you here.</p>
        )}
      </PopoverContent>
    </Popover>
  )
}
