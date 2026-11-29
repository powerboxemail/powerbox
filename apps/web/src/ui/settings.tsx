import { Link, useNavigate, useRouteContext } from '@tanstack/react-router'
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
  ArrowLeft,
  Check,
  Globe,
  Keyboard,
  LogOut,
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
import { initials, loadSession } from './data'
import { DomainList } from './domains'
import { colorScheme, theme, themes, type Theme } from './preferences'
import { ShortcutSettings } from './shortcuts'
import { Signatures } from './signatures'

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
    hint: 'Signatures, blocked senders',
    Icon: Mail,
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
          </>
        ) : id === 'domains' ? (
          <>
            <DomainList session={session} />
            <AccountList session={session} />
          </>
        ) : id === 'mail' ? (
          <>
            <Signatures session={session} />
            <BlockedSenders />
          </>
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

function Account({ session }: { session: Session }) {
  const navigate = useNavigate()
  return (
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
  )
}
