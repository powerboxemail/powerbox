import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { usePreference } from '@ui-sdk/react/preferences'
import { Radio, RadioGroup } from '@ui-sdk/react/radio'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import {
  Blocks,
  Check,
  ChevronRight,
  Clock,
  Keyboard,
  LogOut,
  Monitor,
  Moon,
  ShieldAlert,
  Sun,
  Trash2,
} from 'lucide-react'
import { AccountList } from '../ui/accounts'
import { Signatures } from '../ui/signatures'
import { BlockedSenders } from '../ui/blocked'
import { ShortcutSettings } from '../ui/shortcuts'
import { DomainList } from '../ui/domains'
import { api } from '../mail-api'
import { initials, loadSession } from '../ui/data'
import { Notifications } from '../ui/apps'
import { useCounts } from '../ui/counts'
import { colorScheme, theme, themes, type Theme } from '../ui/preferences'

export const Route = createFileRoute('/_app/settings/')({
  component: SettingsRoute,
})

function Appearance() {
  const scheme = usePreference(colorScheme)
  const current = usePreference(theme)
  return (
    <section className="card">
      <h2>Appearance</h2>
      <p className="hint">Choose how Powerbox looks on this device.</p>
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

function SettingsRoute() {
  const { session } = Route.useRouteContext()
  const navigate = useNavigate()
  const { quarantine = 0 } = useCounts()
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <h1>Settings</h1>
          {/* Phones have no sidebar, so notifications live here too. */}
          <span className="phoneOnly">
            <Notifications />
          </span>
        </div>
      </header>
      <div className="settingsBody">
        <section className="card">
          <div className="cardHead">
            <div>
              <h2>
                <Blocks size={18} /> Apps
              </h2>
              <p className="hint">
                Add features like scam checks, auto-replies and reminders, or
                build your own.
              </p>
            </div>
            <Link to="/apps" className="button">
              Open Apps <ChevronRight size={16} />
            </Link>
          </div>
          <Link
            to="/mail/$folder"
            params={{ folder: 'quarantine' }}
            className="phoneOnly quarantineLink"
          >
            <ShieldAlert size={17} /> Quarantine
            {quarantine > 0 && <em className="count">{quarantine}</em>}
            <ChevronRight size={16} />
          </Link>
          {/* Phones have no sidebar: the folders the tab bar leaves out. */}
          <Link
            to="/mail/$folder"
            params={{ folder: 'snoozed' }}
            className="phoneOnly quarantineLink"
          >
            <Clock size={17} /> Snoozed
            <ChevronRight size={16} />
          </Link>
          <Link
            to="/mail/$folder"
            params={{ folder: 'trash' }}
            className="phoneOnly quarantineLink"
          >
            <Trash2 size={17} /> Trash
            <ChevronRight size={16} />
          </Link>
        </section>
        <DomainList session={session} />
        <AccountList session={session} />
        <Signatures session={session} />
        <BlockedSenders />
        <Appearance />
        <section className="card" id="keyboard">
          <h2>
            <Keyboard size={18} /> Keyboard shortcuts
          </h2>
          <p className="hint">
            Press ? anywhere to see them. Select a shortcut to change it: press
            the new keys, Backspace to remove it, or Esc to cancel.
          </p>
          <ShortcutSettings />
        </section>
        <section className="card">
          <h2>Account</h2>
          <div className="account large">
            <span className="avatar">{initials(session.email)}</span>
            <span className="accountEmail">
              <b>Owner</b>
              {session.email}
            </span>
            <Button
              className="ghost"
              onClick={async () => {
                await api('auth/sign-out', {}).catch(() => {})
                await loadSession(true)
                await navigate({ to: '/login' })
              }}
            >
              <LogOut size={16} />
              Sign out
            </Button>
          </div>
        </section>
      </div>
    </div>
  )
}
