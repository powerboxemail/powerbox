import React from 'react'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs'
import { Shot } from './Shot'

type Capture = (name: string) => string

/** Each built-in app, drawn as a postage stamp. */
export const apps: {
  name: string
  text: string
  tag: string
  ai: boolean
  tone: string
  icon: string
}[] = [
  {
    name: 'Scam Shield',
    text: 'Quarantines phishing and look-alike domains before they reach you, and explains why.',
    tag: 'Before the inbox',
    ai: true,
    tone: '#a8423c',
    icon: 'M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6l-7-3ZM9 12l2 2 4-4',
  },
  {
    name: 'Business Auto-reply',
    text: 'Answers customers from your website and documents, and learns from your edits.',
    tag: 'Can reply',
    ai: true,
    tone: '#2b4fa0',
    icon: 'M10 7 5 12l5 5M5 12h9a5 5 0 0 1 5 5v1',
  },
  {
    name: 'Follow-up Reminders',
    text: 'Reminds you when nobody has replied to mail you sent.',
    tag: 'After you send',
    ai: false,
    tone: '#6b4a9c',
    icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7v5l3 2',
  },
  {
    name: 'Newsletter Digest',
    text: 'Moves newsletters out of the inbox and sends you one daily summary.',
    tag: 'Daily',
    ai: true,
    tone: '#2f6b4f',
    icon: 'M4 5h13v14H6a2 2 0 0 1-2-2V5ZM17 9h3v8a2 2 0 0 1-2 2M7 9h7M7 12h7M7 15h4',
  },
  {
    name: 'VIP Alerts',
    text: 'Stars mail from people who matter and alerts you on Telegram, Slack or Discord.',
    tag: 'Alerts',
    ai: false,
    tone: '#bd5f27',
    icon: 'm12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9Z',
  },
  {
    name: 'Sign-in Codes',
    text: 'Puts one-time codes at the top of the message, so you never hunt for them.',
    tag: 'Before the inbox',
    ai: false,
    tone: '#1f6f86',
    icon: 'M14.5 4a5.5 5.5 0 1 0 0 11 5.5 5.5 0 1 0 0-11M10.6 13.4 4 20M6.5 17.5l2 2M9 15l2 2',
  },
  {
    name: 'Receipts & Invoices',
    text: 'Reads vendor, amount and date into a ledger you can export, with a monthly summary.',
    tag: 'Monthly',
    ai: true,
    tone: '#a5456b',
    icon: 'M6 3h12v18l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5L6 21V3ZM9 8h6M9 11h6M9 14h4',
  },
  {
    name: 'Alias Guard',
    text: 'Warns you when an address you gave one website starts getting mail from another.',
    tag: 'Catch-all',
    ai: false,
    tone: '#3c4352',
    icon: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1',
  },
]

const modes = [
  {
    value: 'off',
    label: 'Off',
    text: 'Installed, but it doesn’t run. Turn it on whenever you’re ready.',
  },
  {
    value: 'dry-run',
    label: 'Dry run',
    text: 'Runs on your real mail and logs what it would have done. Nothing changes.',
  },
  {
    value: 'draft',
    label: 'Draft',
    text: 'Acts on your mail, but every reply waits in Drafts until you read it and press Send.',
  },
  {
    value: 'autopilot',
    label: 'Autopilot',
    text: 'Acts and replies on its own, within the limits you set. Every action is logged and can be undone.',
  },
]

function Postmark({ value, label, index }: { value: string; label: string; index: number }) {
  const ring = 'pm-' + value
  return (
    <svg className="postmark" viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <path id={ring} d="M60 60m-41 0a41 41 0 1 1 82 0 41 41 0 1 1-82 0" />
      </defs>
      <circle cx="60" cy="60" r="54" />
      <circle cx="60" cy="60" r="29" />
      <text className="arc">
        <textPath href={'#' + ring} textLength="252" lengthAdjust="spacing">
          {'POWERBOX ✦ ' + label.toUpperCase() + ' ✦ '}
        </textPath>
      </text>
      <text className="digit" x="60" y="71" textAnchor="middle">
        {index + 1}
      </text>
    </svg>
  )
}

export function Powerapps({ capture }: { capture: Capture }) {
  return (
    <div className="powerapps">
      <header className="powerapps-head" data-reveal>
        <h2 id="powerapps-title">
          An app for <em>every errand.</em>
        </h2>
        <p className="section-lede">
          Powerapps add features to your inbox. Each one runs in its own
          sandbox on your Cloudflare account and only does what you allow.
          Pick from eight, or describe your own in plain words.
        </p>
      </header>

      <ul className="stamps" aria-label="Built-in apps">
        {apps.map((app) => (
          <li
            key={app.name}
            className="stamp"
            style={{ '--tone': app.tone } as React.CSSProperties}
            data-reveal
          >
            <div className="stamp-face">
              <div className="stamp-art">
                <span className="value">{app.tag}</span>
                {app.ai ? <span className="ai">AI</span> : null}
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={app.icon} />
                </svg>
              </div>
              <h3>{app.name}</h3>
              <p>{app.text}</p>
            </div>
          </li>
        ))}
        <li className="stamp blank" data-reveal>
          <div className="stamp-face">
            <div className="stamp-art">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </div>
            <h3>Your idea here</h3>
            <p>
              Describe an app in plain words, like “star mail from my
              accountant”. The builder writes it with Workers AI and tests it
              on your mail.
            </p>
          </div>
        </li>
      </ul>

      <div className="modes-block">
        <div className="modes-phone" data-reveal>
          <Shot
            src={capture('app-mobile')}
            alt="Follow-up Reminders on a phone, set to Dry run, with its usage for the last 14 days"
            frame="phone"
            width={786}
            height={1704}
          />
        </div>
        <div className="modes-copy" data-reveal>
          <h3>
            Try every app in a <em>dry run</em> first.
          </h3>
          <p className="section-lede">
            Each app has four modes. Move it up one step at a time, once you’ve
            seen what it does on your own mail.
          </p>
          <Tabs className="modes" defaultValue="dry-run">
            <TabsList aria-label="App modes">
              {modes.map((m, index) => (
                <TabsTab key={m.value} value={m.value}>
                  <Postmark value={m.value} label={m.label} index={index} />
                  <span className="mode-label">{m.label}</span>
                </TabsTab>
              ))}
            </TabsList>
            {modes.map((m) => (
              <TabsPanel key={m.value} value={m.value} keepMounted>
                {m.text}
              </TabsPanel>
            ))}
          </Tabs>
          <ul className="guarantees" aria-label="Safety rules every app follows">
            <li>Apps only do what you allow, on the addresses you choose.</li>
            <li>Automatic replies only ever go to the original sender.</li>
            <li>Every action is logged, and nearly everything can be undone.</li>
          </ul>
        </div>
      </div>
    </div>
  )
}
