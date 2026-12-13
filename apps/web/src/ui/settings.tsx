import { Link, useRouteContext } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Password } from './password'
import { SignOut } from './sign-out'
import { usePreference } from '@ui-sdk/react/preferences'
import { Radio, RadioGroup } from '@ui-sdk/react/radio'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import {
  ArrowLeft,
  Check,
  Globe,
  Keyboard,
  KeyRound,
  Mail,
  Monitor,
  Moon,
  SlidersHorizontal,
  Sun,
} from 'lucide-react'
import type { Session } from '../model'
import { api } from '../mail-api'
import { AccountList } from './accounts'
import { BlockedSenders } from './blocked'
import { initials } from './data'
import { DevelopersSettings } from './developers'
import { ConnectedDevices } from './devices'
import { DomainList } from './domains'
import { MailPortability } from './portability'
import { PushSettings } from './push-settings'
import {
  colorScheme,
  theme,
  themes,
  undoSend,
  undoSendSeconds,
  type Theme,
} from './preferences'
import { ShortcutSettings } from './shortcuts'
import { Signatures } from './signatures'
import { toast } from './toast'
import { useState } from 'react'

/** Settings, grouped so each page holds one kind of thing. */
export const sections = [
  {
    id: 'general',
    label: 'General',
    hint: 'Appearance and your account',
    Icon: SlidersHorizontal,
  },
  {
    id: 'domains',
    label: 'Domains & accounts',
    hint: 'Addresses and Cloudflare',
    Icon: Globe,
  },
  {
    id: 'mail',
    label: 'Mail',
    hint: 'Sending, signatures, blocking',
    Icon: Mail,
  },
  {
    id: 'developers',
    label: 'API & MCP',
    hint: 'Scoped keys, webhooks, audit log',
    Icon: KeyRound,
  },
  {
    id: 'shortcuts',
    label: 'Keyboard shortcuts',
    hint: 'The keys for every action',
    Icon: Keyboard,
  },
] as const

export type SectionId = (typeof sections)[number]['id']
export const isSection = (value: string): value is SectionId =>
  sections.some((s) => s.id === value)

/**
 * The section a settings path belongs to. The bare /settings shows General,
 * and an account's or a domain's own page sits under Domains & accounts.
 */
export function sectionOf(path: string): SectionId | null {
  const first = path.replace(/^\/settings\/?/, '').split('/')[0] ?? ''
  if (!first) return 'general'
  if (first === 'accounts') return 'domains'
  return isSection(first) ? first : null
}

export function SettingsSection({ id }: { id: SectionId }) {
  const { session } = useRouteContext({ from: '/_app' })
  const section = sections.find((s) => s.id === id)!
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <Link
            to="/settings"
            className="button ghost icon settingsBack"
            aria-label="All settings"
          >
            <ArrowLeft size={20} />
          </Link>
          <h1>{section.label}</h1>
        </div>
      </header>
      <div className="settingsBody">
        {id === 'general' ? (
          <>
            <Appearance />
            <Account session={session} />
            <PushSettings />
            <ConnectedDevices />
          </>
        ) : id === 'domains' ? (
          <>
            <DomainList session={session} />
            {session.admin && <AccountList session={session} />}
          </>
        ) : id === 'mail' ? (
          <>
            <Sending />
            {session.admin && <Signatures session={session} />}
            <MailPortability session={session} />
            <BlockedSenders />
          </>
        ) : id === 'developers' ? (
          <DevelopersSettings admin={session.admin} />
        ) : (
          <section className="card" id="keyboard">
            <p className="hint">
              Press ? anywhere to see them. Select a shortcut to change it:
              press the new keys, Backspace to remove it, or Esc to cancel.
            </p>
            <ShortcutSettings />
          </section>
        )}
      </div>
    </div>
  )
}

function Appearance() {
  const scheme = usePreference(colorScheme)
  const current = usePreference(theme)
  return (
    <section className="card">
      <h2>Appearance</h2>
      <p className="hint">Choose how powerbox looks on this device.</p>
      <Field className="settingRow">
        <FieldLabel>Mode</FieldLabel>
        <SegmentedControl
          value={scheme.value}
          onValueChange={(value) => value && colorScheme.set(value)}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="system">
            <Monitor size={15} /> System
          </SegmentedControlItem>
          <SegmentedControlItem value="light">
            <Sun size={15} /> Light
          </SegmentedControlItem>
          <SegmentedControlItem value="dark">
            <Moon size={15} /> Dark
          </SegmentedControlItem>
        </SegmentedControl>
      </Field>
      <Field className="settingRow stacked">
        <FieldLabel>Theme</FieldLabel>
        <RadioGroup
          className="themeGrid"
          value={current.value}
          onValueChange={(value) => value && theme.set(value as Theme)}
        >
          {themes.map((t) => (
            <label
              key={t.value}
              className="themeCard"
              style={{ '--swatch': t.swatch } as React.CSSProperties}
            >
              <Radio value={t.value} className="themeRadio">
                <span className="swatch">
                  <span className="swatchAccent" />
                  <Check size={14} className="swatchCheck" />
                </span>
              </Radio>
              {t.label}
            </label>
          ))}
        </RadioGroup>
      </Field>
    </section>
  )
}

function Sending() {
  const delay = usePreference(undoSend)
  return (
    <section className="card">
      <h2>Sending</h2>
      <p className="hint">
        After you press Send, the message waits this long before it goes, so you
        can undo it. On this device.
      </p>
      <Field className="settingRow">
        <FieldLabel>Undo send</FieldLabel>
        <SegmentedControl
          value={delay.value}
          onValueChange={(value) =>
            value && undoSend.set(value as (typeof undoSendSeconds)[number])
          }
        >
          <SegmentedControlIndicator />
          {undoSendSeconds.map((s) => (
            <SegmentedControlItem key={s} value={s}>
              {s === '0' ? 'Off' : s + 's'}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </Field>
    </section>
  )
}

function Account({ session }: { session: Session }) {
  return (
    <section className="card">
      <h2>Account</h2>
      <div className="account large">
        <span className="avatar">{initials(session.email)}</span>
        <span className="accountEmail">
          <b>Owner</b>
          {session.email}
        </span>
        <SignOut className="ghost" label="Sign out" />
      </div>
      <ChangePassword email={session.email} />
    </section>
  )
}

/** The owner's password, behind the current one. */
function ChangePassword({ email }: { email: string }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [others, setOthers] = useState(true)
  if (!open)
    return (
      <Button className="ghost changePassword" onClick={() => setOpen(true)}>
        <KeyRound size={16} />
        Change password
      </Button>
    )
  return (
    <form
      className="passwordForm"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        const form = e.currentTarget
        const fields = new FormData(form)
        const current = String(fields.get('current'))
        const next = String(fields.get('next'))
        if (next.length < 12) return setError('Use at least 12 characters.')
        if (next !== fields.get('confirm'))
          return setError('The new passwords don’t match.')
        if (next === current)
          return setError('Choose a password you haven’t used here.')
        setBusy(true)
        setError('')
        try {
          await api('auth/change-password', {
            currentPassword: current,
            newPassword: next,
            revokeOtherSessions: others,
          })
          form.reset()
          setOpen(false)
          toast(
            others
              ? 'Password changed. Other devices are signed out.'
              : 'Password changed',
            { type: 'success' },
          )
        } catch (err) {
          const message = (err as Error).message
          setError(
            /invalid password|incorrect/i.test(message)
              ? 'Your current password isn’t right.'
              : message,
          )
        } finally {
          setBusy(false)
        }
      }}
    >
      <h3>Change password</h3>
      {/* Lets password managers update the right entry. */}
      <input
        type="text"
        name="username"
        autoComplete="username"
        value={email}
        readOnly
        hidden
      />
      <Field name="current">
        <FieldLabel>Current password</FieldLabel>
        <Password autoComplete="current-password" required autoFocus />
      </Field>
      <Field name="next">
        <FieldLabel>New password</FieldLabel>
        <Password autoComplete="new-password" required />
        <FieldDescription>At least 12 characters.</FieldDescription>
      </Field>
      <Field name="confirm">
        <FieldLabel>Confirm new password</FieldLabel>
        <Password autoComplete="new-password" required />
      </Field>
      <label className="checkLine">
        <Checkbox
          checked={others}
          onCheckedChange={(c) => setOthers(c === true)}
        >
          <CheckboxIndicator aria-hidden="true">
            <Check size={13} strokeWidth={3} />
          </CheckboxIndicator>
        </Checkbox>
        Sign out on my other devices
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="cardActions">
        <Button
          className="ghost"
          onClick={() => {
            setOpen(false)
            setError('')
          }}
        >
          Cancel
        </Button>
        <Button type="submit" className="primary" disabled={busy}>
          {busy ? 'Saving…' : 'Change password'}
        </Button>
      </div>
    </form>
  )
}
