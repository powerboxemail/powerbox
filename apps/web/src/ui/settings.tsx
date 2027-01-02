import { Link, useRouteContext, useRouter } from '@tanstack/react-router'
import { PowerappsSwitch } from './powerapps-controls'
import { loadSession } from './data'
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
  ExternalLink,
  KeyRound,
  Monitor,
  Moon,
  Play,
  Sun,
  Volume2,
} from 'lucide-react'
import clientEdition from '#edition/client'
import { resolveAppVersion } from '../build'
import type { Session } from '../model'
import { api } from '../mail-api'
import { AccountList } from './accounts'
import { AuditLog } from './audit-log'
import { BlockedSenders } from './blocked'
import { playChime } from './chime'
import { DevelopersSettings } from './developers'
import { ConnectedDevices } from './devices'
import { DomainList } from './domains'
import { InboxRules } from './inbox-rules'
import { MailPortability } from './portability'
import { PictureButton } from './picture-dialog'
import { PushSettings } from './push-settings'
import {
  colorScheme,
  newMailSound,
  remoteImages,
  theme,
  themes,
  undoSend,
  undoSendSeconds,
  type Theme,
} from './preferences'
import { sections, type SectionId } from './settings-sections'
import { ShortcutSettings } from './shortcuts'
import { Signatures } from './signatures'
import { toast } from './toast'
import { useEffect, useState } from 'react'

/** On phones, from a section back to the list. */
export function SettingsBack() {
  return (
    <Link
      to="/settings"
      className="button ghost icon settingsBack"
      aria-label="All settings"
    >
      <ArrowLeft size={20} />
    </Link>
  )
}

export function SettingsSection({ id }: { id: SectionId }) {
  const { session } = useRouteContext({ from: '/_app' })
  const section = sections.find((s) => s.id === id)!
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <SettingsBack />
          <h1>{section.label}</h1>
        </div>
      </header>
      <div className="settingsBody">
        {id === 'general' ? (
          <>
            <Appearance />
            <Account session={session} />
            {session.admin && <WorkspaceAccessSettings session={session} />}
            <NewMailSound />
            <PushSettings />
            <ConnectedDevices />
            <VersionFooter />
          </>
        ) : id === 'domains' ? (
          <>
            <DomainList session={session} />
            {session.admin && <AccountList session={session} />}
          </>
        ) : id === 'mail' ? (
          <>
            <Images />
            <Sending />
            {session.admin && <Signatures session={session} />}
            <MailPortability session={session} />
            <InboxRules session={session} />
            <BlockedSenders />
          </>
        ) : id === 'developers' ? (
          <>
            <DevelopersSettings
              admin={session.admin}
              identities={session.identities}
              domains={session.domains}
              apps={session.apps}
              initialMcpSettings={session.workspaceSettings?.mcp}
              origin={session.apiOrigin}
            />
            {session.admin && (
              <p className="hint">
                Every API and MCP call is in the{' '}
                <Link to="/settings/$section" params={{ section: 'audit' }}>
                  audit log
                </Link>
                .
              </p>
            )}
          </>
        ) : id === 'audit' ? (
          <AuditLog />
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

function VersionFooter() {
  const info = resolveAppVersion(clientEdition.version)
  return (
    <footer className="settingsVersion">
      <span>
        {info.label} v{info.version}
        {info.isCloudEdition ? ` · Core v${info.coreVersion}` : ''}
      </span>
      <a
        href={info.changelogUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="settingsVersionLink"
      >
        What’s new <ExternalLink size={13} aria-hidden="true" />
      </a>
    </footer>
  )
}

function WorkspaceAccessSettings({ session }: { session: Session }) {
  const router = useRouter()
  const initial = session.workspaceSettings ?? {
    adminMailboxAccess: 'all' as const,
    directInternalDelivery: true,
  }
  const [adminAccess, setAdminAccess] = useState<'all' | 'assigned_only'>(
    initial.adminMailboxAccess,
  )
  const [directDelivery, setDirectDelivery] = useState(
    initial.directInternalDelivery,
  )
  const [powerappsOn, setPowerappsOn] = useState(
    session.workspaceSettings?.powerappsEnabled ?? session.apps,
  )
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    setPowerappsOn(session.workspaceSettings?.powerappsEnabled ?? session.apps)
  }, [session.workspaceSettings?.powerappsEnabled, session.apps])

  const save = async (patch: {
    adminMailboxAccess?: 'all' | 'assigned_only'
    directInternalDelivery?: boolean
    powerappsEnabled?: boolean
  }) => {
    const prevPowerapps = powerappsOn
    if (patch.powerappsEnabled !== undefined) setPowerappsOn(patch.powerappsEnabled)
    setSaving(true)
    try {
      const updated = await api<{
        adminMailboxAccess: 'all' | 'assigned_only'
        directInternalDelivery: boolean
        powerappsEnabled?: boolean
      }>('workspace/settings', patch)
      setAdminAccess(updated.adminMailboxAccess)
      setDirectDelivery(updated.directInternalDelivery)
      if (updated.powerappsEnabled !== undefined) setPowerappsOn(updated.powerappsEnabled)
      if (patch.powerappsEnabled !== undefined) {
        await loadSession(true)
        await router.invalidate()
      }
      toast('Workspace settings saved')
    } catch (e) {
      if (patch.powerappsEnabled !== undefined) setPowerappsOn(prevPowerapps)
      toast((e as Error).message, { type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="card">
      <h2>Workspace</h2>
      <p className="hint">
        Configure mailbox access and internal mail delivery for this workspace.
      </p>
      {session.appsAvailable && (
        <PowerappsSwitch
          enabled={powerappsOn}
          busy={saving}
          onChange={(powerappsEnabled) => void save({ powerappsEnabled })}
        />
      )}
      {session.team && (
        <Field className="settingRow">
          <FieldLabel>Admin mailbox access</FieldLabel>
          <SegmentedControl
            value={adminAccess}
            disabled={saving}
            onValueChange={(value) => {
              if (value === 'all' || value === 'assigned_only') {
                setAdminAccess(value)
                void save({ adminMailboxAccess: value })
              }
            }}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="all">All mailboxes</SegmentedControlItem>
            <SegmentedControlItem value="assigned_only">
              Assigned only
            </SegmentedControlItem>
          </SegmentedControl>
        </Field>
      )}
      <Field className="settingRow">
        <FieldLabel>Direct internal delivery</FieldLabel>
        <SegmentedControl
          value={directDelivery ? 'on' : 'off'}
          disabled={saving}
          onValueChange={(value) => {
            if (value === 'on' || value === 'off') {
              const next = value === 'on'
              setDirectDelivery(next)
              void save({ directInternalDelivery: next })
            }
          }}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="on">On</SegmentedControlItem>
          <SegmentedControlItem value="off">Off</SegmentedControlItem>
        </SegmentedControl>
      </Field>
    </section>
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

function NewMailSound() {
  const sound = usePreference(newMailSound)
  return (
    <section className="card">
      <h2>
        <Volume2 size={18} /> New mail sound
      </h2>
      <p className="hint">
        The powerbox chime, when mail reaches your inbox while powerbox is open
        in a tab. On this device.
      </p>
      <Field className="settingRow">
        <FieldLabel>Play a sound</FieldLabel>
        <span className="soundControls">
          <Button
            className="ghost small"
            onClick={() =>
              void playChime().catch((e: Error) =>
                toast(e.message, { type: 'error' }),
              )
            }
          >
            <Play size={14} /> Listen
          </Button>
          <SegmentedControl
            value={sound.value}
            onValueChange={(value) =>
              value && newMailSound.set(value as 'on' | 'off')
            }
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="on">On</SegmentedControlItem>
            <SegmentedControlItem value="off">Off</SegmentedControlItem>
          </SegmentedControl>
        </span>
      </Field>
    </section>
  )
}

function Images() {
  const images = usePreference(remoteImages)
  return (
    <section className="card">
      <h2>Images</h2>
      <p className="hint">
        Loading an image can tell the sender you opened their mail. It never
        shows them your IP address, and tracking pixels are always removed. Mail
        in Quarantine always asks first. On this device.
      </p>
      <Field className="settingRow">
        <FieldLabel>Show images</FieldLabel>
        <SegmentedControl
          value={images.value}
          onValueChange={(value) =>
            value && remoteImages.set(value as 'ask' | 'always')
          }
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="ask">Ask first</SegmentedControlItem>
          <SegmentedControlItem value="always">Always</SegmentedControlItem>
        </SegmentedControl>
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
        <PictureButton email={session.email} name={session.email} />
        <span className="accountEmail">
          <b>{session.admin ? 'Admin' : 'Member'}</b>
          {session.email}
        </span>
        <SignOut className="" label="Sign out" />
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
      <Button className="changePassword" onClick={() => setOpen(true)}>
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
