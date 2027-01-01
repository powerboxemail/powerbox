import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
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
import { Check, Filter, Play, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Session } from '../model'
import { api } from '../mail-api'
import { toast } from './toast'

export type RuleFolder = 'archive' | 'trash' | 'quarantine'

export type InboxRuleItem = {
  id: string
  name: string
  enabled: boolean
  position: number
  address: string | null
  matchFrom: string | null
  matchTo: string | null
  matchSubject: string | null
  matchHasAttachment: boolean
  actionFolder: RuleFolder | null
  actionLabel: string | null
  actionMarkRead: boolean
  actionStar: boolean
  actionMute: boolean
  actionAssign: string | null
  stopProcessing: boolean
}

export type RulesTransport = {
  list: () => Promise<{ items: InboxRuleItem[] }>
  create: (body: {
    name: string
    address?: string | null
    matchFrom?: string | null
    matchSubject?: string | null
    matchHasAttachment?: boolean
    actionFolder?: RuleFolder | null
    actionLabel?: string | null
    actionMarkRead?: boolean
    actionStar?: boolean
    actionMute?: boolean
    stopProcessing?: boolean
  }) => Promise<{ rule: InboxRuleItem }>
  update: (
    body: { id: string } & Partial<InboxRuleItem>,
  ) => Promise<{ rule: InboxRuleItem }>
  remove: (body: { id: string }) => Promise<unknown>
  run: (body: { id: string }) => Promise<{ matched: number }>
}

const defaultTransport: RulesTransport = {
  list: () => api<{ items: InboxRuleItem[] }>('rules'),
  create: (body) => api<{ rule: InboxRuleItem }>('rules', body),
  update: (body) => api<{ rule: InboxRuleItem }>('rules/update', body),
  remove: (body) => api('rules/delete', body),
  run: (body) => api<{ matched: number }>('rules/run', body),
}

function summarizeRule(rule: InboxRuleItem) {
  const when: string[] = []
  if (rule.address) when.push(`To ${rule.address}`)
  if (rule.matchFrom) when.push(`From ${rule.matchFrom}`)
  if (rule.matchSubject) when.push(`Subject “${rule.matchSubject}”`)
  if (rule.matchHasAttachment) when.push('Has attachment')

  const then: string[] = []
  if (rule.actionFolder === 'archive') then.push('Archive')
  else if (rule.actionFolder === 'trash') then.push('Trash')
  else if (rule.actionFolder === 'quarantine') then.push('Quarantine')
  if (rule.actionLabel) then.push(`Label “${rule.actionLabel}”`)
  if (rule.actionMarkRead) then.push('Mark read')
  if (rule.actionStar) then.push('Star')
  if (rule.actionMute) then.push('Mute')
  if (rule.actionAssign) then.push(`Assign ${rule.actionAssign}`)
  if (rule.stopProcessing) then.push('Stop later rules')

  return `${when.join(' & ')} → ${then.join(', ')}`
}

export function InboxRules({
  session,
  transport = defaultTransport,
}: {
  session: Pick<Session, 'addresses' | 'admin'>
  transport?: RulesTransport
}) {
  const [items, setItems] = useState<InboxRuleItem[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [address, setAddress] = useState<string>(
    session.admin ? '__all__' : (session.addresses[0] ?? '__all__'),
  )
  const [matchFrom, setMatchFrom] = useState('')
  const [matchSubject, setMatchSubject] = useState('')
  const [matchHasAttachment, setMatchHasAttachment] = useState(false)
  const [actionFolder, setActionFolder] = useState<'inbox' | RuleFolder>('inbox')
  const [actionLabel, setActionLabel] = useState('')
  const [actionMarkRead, setActionMarkRead] = useState(false)
  const [actionStar, setActionStar] = useState(false)
  const [actionMute, setActionMute] = useState(false)
  const [stopProcessing, setStopProcessing] = useState(false)

  const load = () =>
    transport.list().then(
      (r) => setItems(r.items),
      (e) => toast((e as Error).message, { type: 'error' }),
    )

  useEffect(() => {
    void load()
  }, [])

  const hasCondition =
    !!matchFrom.trim() || !!matchSubject.trim() || matchHasAttachment
  const hasAction =
    actionFolder !== 'inbox' ||
    !!actionLabel.trim() ||
    actionMarkRead ||
    actionStar ||
    actionMute
  const canCreate = !!name.trim() && hasCondition && hasAction && !busy

  const handleCreate = async () => {
    if (!canCreate) return
    setBusy(true)
    try {
      const { rule } = await transport.create({
        name: name.trim(),
        address: address === '__all__' ? null : address,
        matchFrom: matchFrom.trim() || null,
        matchSubject: matchSubject.trim() || null,
        matchHasAttachment,
        actionFolder: actionFolder === 'inbox' ? null : actionFolder,
        actionLabel: actionLabel.trim() || null,
        actionMarkRead,
        actionStar,
        actionMute,
        stopProcessing,
      })
      setItems((prev) => [...(prev ?? []), rule])
      setName('')
      setMatchFrom('')
      setMatchSubject('')
      setMatchHasAttachment(false)
      setActionFolder('inbox')
      setActionLabel('')
      setActionMarkRead(false)
      setActionStar(false)
      setActionMute(false)
      setStopProcessing(false)
      toast(`Rule “${rule.name}” created`)
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const toggleRule = async (rule: InboxRuleItem, enabled: boolean) => {
    setBusy(true)
    try {
      const { rule: updated } = await transport.update({ id: rule.id, enabled })
      setItems((prev) =>
        (prev ?? []).map((item) => (item.id === rule.id ? updated : item)),
      )
      toast(enabled ? `Enabled “${rule.name}”` : `Paused “${rule.name}”`)
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const runNow = async (rule: InboxRuleItem) => {
    setBusy(true)
    try {
      const { matched } = await transport.run({ id: rule.id })
      toast(
        matched === 0
          ? `No existing messages matched “${rule.name}”`
          : `Applied “${rule.name}” to ${matched} ${matched === 1 ? 'message' : 'messages'}`,
      )
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const removeRule = async (rule: InboxRuleItem) => {
    setBusy(true)
    try {
      await transport.remove({ id: rule.id })
      setItems((prev) => (prev ?? []).filter((item) => item.id !== rule.id))
      toast(`Deleted “${rule.name}”`)
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card" id="rules">
      <h2>
        <Filter size={18} /> Inbox rules
      </h2>
      <p className="hint">
        Automatically archive, label, star, mark read, or route incoming mail as
        it arrives — no extensions or apps required.
      </p>

      {items && items.length > 0 && (
        <ul className="addressRows">
          {items.map((r) => (
            <li key={r.id} className="addressRow ruleRow">
              <span className="addressMain">
                <b>{r.name}</b>
                <small className="hint">{summarizeRule(r)}</small>
              </span>
              <span className="ruleControls">
                <Switch
                  checked={r.enabled}
                  disabled={busy}
                  aria-label={`Enable ${r.name}`}
                  onCheckedChange={(checked) => void toggleRule(r, checked)}
                >
                  <SwitchThumb />
                </Switch>
                <Button
                  className="ghost small"
                  disabled={busy}
                  aria-label={`Run ${r.name} now`}
                  title="Run on existing mail"
                  onClick={() => void runNow(r)}
                >
                  <Play size={14} /> Run
                </Button>
                <Button
                  className="ghost icon small danger"
                  disabled={busy}
                  aria-label={`Delete ${r.name}`}
                  title="Delete rule"
                  onClick={() => void removeRule(r)}
                >
                  <Trash2 size={15} />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {items && items.length === 0 && (
        <p className="hint">No inbox rules yet. Create one below.</p>
      )}

      <form
        className="ruleForm"
        onSubmit={(e) => {
          e.preventDefault()
          void handleCreate()
        }}
      >
        <div className="ruleGrid">
          <Field>
            <FieldLabel>Rule name</FieldLabel>
            <Input
              value={name}
              onValueChange={setName}
              placeholder="Stripe receipts"
              autoComplete="off"
            />
          </Field>
          {session.addresses.length > 1 && (
            <Field>
              <FieldLabel>Mailbox scope</FieldLabel>
              <Select
                value={address}
                onValueChange={(v) => v && setAddress(v)}
              >
                <SelectTrigger className="selectTrigger">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="menu">
                  {session.admin && (
                    <SelectItem value="__all__" label="All mailboxes">
                      <SelectItemIndicator />
                      All mailboxes
                    </SelectItem>
                  )}
                  {session.addresses.map((addr) => (
                    <SelectItem key={addr} value={addr} label={addr}>
                      <SelectItemIndicator />
                      {addr}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          <Field>
            <FieldLabel>From contains</FieldLabel>
            <Input
              value={matchFrom}
              onValueChange={setMatchFrom}
              placeholder="@stripe.com or receipts@"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <Field>
            <FieldLabel>Subject contains</FieldLabel>
            <Input
              value={matchSubject}
              onValueChange={setMatchSubject}
              placeholder="Receipt or Invoice"
              autoComplete="off"
            />
          </Field>
        </div>

        <label className="checkRow">
          <Checkbox
            checked={matchHasAttachment}
            onCheckedChange={(c) => setMatchHasAttachment(c === true)}
          >
            <CheckboxIndicator aria-hidden="true">
              <Check size={13} strokeWidth={3} />
            </CheckboxIndicator>
          </Checkbox>
          <span>Only messages with attachments</span>
        </label>

        <div className="ruleGrid">
          <Field>
            <FieldLabel>Move to</FieldLabel>
            <SegmentedControl
              value={actionFolder}
              onValueChange={(v) =>
                setActionFolder(v as 'inbox' | RuleFolder)
              }
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="inbox">Inbox</SegmentedControlItem>
              <SegmentedControlItem value="archive">
                Archive
              </SegmentedControlItem>
              <SegmentedControlItem value="trash">Trash</SegmentedControlItem>
              <SegmentedControlItem value="quarantine">
                Quarantine
              </SegmentedControlItem>
            </SegmentedControl>
          </Field>
          <Field>
            <FieldLabel>Apply label</FieldLabel>
            <Input
              value={actionLabel}
              onValueChange={setActionLabel}
              placeholder="receipts"
              autoComplete="off"
            />
          </Field>
        </div>

        <div className="ruleChecks">
          <label className="checkRow">
            <Checkbox
              checked={actionMarkRead}
              onCheckedChange={(c) => setActionMarkRead(c === true)}
            >
              <CheckboxIndicator aria-hidden="true">
                <Check size={13} strokeWidth={3} />
              </CheckboxIndicator>
            </Checkbox>
            <span>Mark as read</span>
          </label>
          <label className="checkRow">
            <Checkbox
              checked={actionStar}
              onCheckedChange={(c) => setActionStar(c === true)}
            >
              <CheckboxIndicator aria-hidden="true">
                <Check size={13} strokeWidth={3} />
              </CheckboxIndicator>
            </Checkbox>
            <span>Star message</span>
          </label>
          <label className="checkRow">
            <Checkbox
              checked={actionMute}
              onCheckedChange={(c) => setActionMute(c === true)}
            >
              <CheckboxIndicator aria-hidden="true">
                <Check size={13} strokeWidth={3} />
              </CheckboxIndicator>
            </Checkbox>
            <span>Mute conversation</span>
          </label>
          <label className="checkRow">
            <Checkbox
              checked={stopProcessing}
              onCheckedChange={(c) => setStopProcessing(c === true)}
            >
              <CheckboxIndicator aria-hidden="true">
                <Check size={13} strokeWidth={3} />
              </CheckboxIndicator>
            </Checkbox>
            <span>Stop later rules</span>
          </label>
        </div>

        <div className="ruleActions">
          <Button type="submit" className="primary" disabled={!canCreate}>
            Create rule
          </Button>
        </div>
      </form>
    </section>
  )
}
