import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs'

type Screen = {
  id: string
  label: string
  src: string
  alt: string
  caption: string
}

const SCREENS: readonly Screen[] = [
  {
    id: 'home',
    label: 'Home dashboard',
    src: '/powerapps-home.png',
    alt: 'Powerbox Home dashboard with Mail Pulse cards, Daily Brief, To-do, Follow-up Reminders, and Open deals widgets',
    caption:
      'Customizable Home dashboard with Mail Pulse cards, Daily Brief, To-do, Follow-up Reminders, and Open deals.',
  },
  {
    id: 'hub',
    label: 'Apps Hub',
    src: '/powerapps-hub.png',
    alt: 'Powerbox Apps Hub showing 17 active Powerapps, 7-day run telemetry, Cloudflare Workers AI status, and an MCP proposal awaiting review',
    caption:
      'One workspace hub for all 17 built-in apps, 7-day run telemetry, AI provider status, and pending MCP proposals.',
  },
  {
    id: 'studio',
    label: 'Powerapps Studio',
    src: '/powerapps-studio.png',
    alt: 'Powerapps Studio IDE with agent chat on the left, syntax-highlighted JavaScript editor in the center, and MCP permission review on the right',
    caption:
      'Built-in IDE with agent chat, syntax-highlighted code editor, recent-mail dry-runs, and per-permission approval for MCP drafts.',
  },
  {
    id: 'detail',
    label: 'App controls',
    src: '/powerapps-detail.png',
    alt: 'Business Auto-reply detail view showing Dry run, Draft, and Autopilot mode guardrails, surface toggles, and Knowledge, Memory, Activity, and Code tabs',
    caption:
      'Granular guardrails for every app: Dry run, Draft, or Autopilot limits, surface toggles, Knowledge, Memory, Activity, and source history.',
  },
] as const

type AppItem = {
  name: string
  where: string
  description: string
}

type Category = {
  id: string
  label: string
  apps: readonly AppItem[]
}

const CATEGORIES: readonly Category[] = [
  {
    id: 'protect',
    label: 'Protect & triage',
    apps: [
      {
        name: 'Scam Shield',
        where: 'Before inbox',
        description:
          'Checks SPF, DKIM, DMARC, look-alike domains, changed bank details, and mismatched links before mail hits your inbox. Risky messages go straight to Quarantine with a clear reason.',
      },
      {
        name: 'Smart Labels',
        where: 'Inbox & past mail',
        description:
          'Sorts incoming and older mail using labels described in plain language, and learns automatically whenever you correct a label.',
      },
      {
        name: 'Alias Guard',
        where: 'Catch-all domains',
        description:
          'Notices when an address you gave one website starts receiving mail from somewhere else and flags leaked aliases.',
      },
      {
        name: 'Newsletter Digest',
        where: 'Daily schedule',
        description:
          'Keeps newsletters out of your main inbox and rolls them into one quiet daily summary you can scan in seconds.',
      },
      {
        name: 'Sign-in Codes',
        where: 'List chips & banner',
        description:
          'Extracts one-time login codes right onto the message row and top of the email so you never dig through HTML templates.',
      },
    ],
  },
  {
    id: 'write',
    label: 'Write & reply',
    apps: [
      {
        name: 'Business Auto-reply',
        where: 'Draft or Autopilot',
        description:
          'Answers customer email from your website, PDFs, and past edits. Starts in Draft mode, learns from every change you make, and checks its own facts before sending in Autopilot.',
      },
      {
        name: 'Writing Helper',
        where: 'Compose tools',
        description:
          'Fixes spelling, tightens wording, shifts tone, translates, or turns quick notes into a full reply inline while you compose.',
      },
      {
        name: 'Saved Replies',
        where: 'Compose tools',
        description:
          'Inserts reusable answers with one click and fills in {name} automatically from the person you are writing to.',
      },
      {
        name: 'Send Check',
        where: 'Before send',
        description:
          'Pauses a message before it leaves if you forgot an attachment, left a blank placeholder, or mistyped a recipient address.',
      },
    ],
  },
  {
    id: 'track',
    label: 'Track & focus',
    apps: [
      {
        name: 'Daily Brief',
        where: 'Home & morning brief',
        description:
          'Summarizes what actually needs you today, why it matters, and by when — delivered each morning and pinned on Home.',
      },
      {
        name: 'Receipts & Invoices',
        where: 'Sidebar ledger & CSV',
        description:
          'Reads vendors, totals, due dates, and invoice numbers from emails and PDF attachments into an exportable ledger with due reminders.',
      },
      {
        name: 'Deals',
        where: 'Sidebar board & Home',
        description:
          'Tracks customer conversations across pipeline stages with open deal totals and alerts when active threads go quiet.',
      },
      {
        name: 'Follow-up Reminders',
        where: 'Sent mail & Home',
        description:
          'Notices sent messages waiting on a reply and brings them back with a ready-to-send follow-up draft after a few working days.',
      },
      {
        name: 'To-do',
        where: 'Home & floating',
        description:
          'A lightweight checklist on Home or floating beside your inbox — type items in or add any email to come back to.',
      },
    ],
  },
  {
    id: 'signals',
    label: 'Signals & context',
    apps: [
      {
        name: 'VIP Alerts',
        where: 'Telegram, Slack, Discord',
        description:
          'Stars mail from important senders and sends instant alerts in powerbox, Telegram, Slack, Discord, or any approved webhook.',
      },
      {
        name: 'Mail Rhythm',
        where: 'Home heatmap',
        description:
          'Maps when your mail arrives hour by hour across four weeks so you can spot the quietest blocks for deep work.',
      },
      {
        name: 'People',
        where: 'Beside messages',
        description:
          'Shows relationship history and past conversations with each sender right beside the thread you are reading.',
      },
    ],
  },
] as const

const SURFACES = [
  'Home dashboard widgets',
  'Sidebar app pages',
  'Beside open messages',
  'Message-list chips',
  'Compose tools',
  'Floating panels',
] as const

const PILLARS = [
  {
    badge: 'Isolated runtime',
    title: 'Sandboxed Dynamic Workers, never direct mailbox access',
    body: 'Every app runs in its own Cloudflare Dynamic Worker on your account. Instead of touching D1 or R2 directly, apps return declarative effects checked against your granted permissions and allowed network hosts — audited and undoable.',
  },
  {
    badge: 'Studio IDE & BYO AI',
    title: 'Build apps in chat or code with your own AI provider',
    body: 'Describe a workflow or edit JavaScript in Powerapps Studio, check syntax, and dry-run on recent mail before installing. Use Cloudflare Workers AI, OpenRouter, or any OpenAI-compatible endpoint — with no silent cross-provider fallback.',
  },
  {
    badge: 'MCP authoring',
    title: 'Let your MCP agent draft apps for human approval',
    body: 'Connect Claude Code, Cursor, or T3 Code over MCP so agents read the Powerapps guide and submit code drafts. Proposals stay unprivileged until an admin reviews the source, network hosts, and permissions and installs them.',
  },
  {
    badge: 'Operable at scale',
    title: 'One-click workspace shutoff and live monitoring',
    body: 'Turn Powerapps off or back on across the workspace in one click without interrupting incoming mail or losing installed apps. Track runs, failures, latency, retries, and token usage under Apps → Performance with zero prompt or mail text stored.',
  },
] as const

export function Powerapps() {
  return (
    <div className="powerapps-shell">
      <Tabs defaultValue="home" className="powerapps-showcase">
        <div className="powerapps-tabs-bar">
          <TabsList aria-label="Powerapps screens" className="powerapps-tablist">
            <TabsIndicator className="powerapps-indicator" />
            {SCREENS.map((screen) => (
              <TabsTab key={screen.id} value={screen.id} className="powerapps-tab">
                {screen.label}
              </TabsTab>
            ))}
          </TabsList>
        </div>

        {SCREENS.map((screen, index) => (
          <TabsPanel key={screen.id} value={screen.id} className="powerapps-shot-panel">
            <figure className="powerapps-frame">
              <img
                src={screen.src}
                width={2880}
                height={1800}
                alt={screen.alt}
                loading={index === 0 ? 'eager' : 'lazy'}
                decoding="async"
              />
              <figcaption>{screen.caption}</figcaption>
            </figure>
          </TabsPanel>
        ))}
      </Tabs>

      <Tabs defaultValue="protect" className="powerapps-tabs">
        <div className="powerapps-tabs-bar">
          <TabsList aria-label="Powerapps categories" className="powerapps-tablist">
            <TabsIndicator className="powerapps-indicator" />
            {CATEGORIES.map((category) => (
              <TabsTab key={category.id} value={category.id} className="powerapps-tab">
                {category.label}
              </TabsTab>
            ))}
          </TabsList>
        </div>

        {CATEGORIES.map((category) => (
          <TabsPanel
            key={category.id}
            value={category.id}
            keepMounted
            className="powerapps-panel"
          >
            <div className="powerapps-grid">
              {category.apps.map((app) => (
                <article key={app.name} className="powerapps-card">
                  <div className="powerapps-card-head">
                    <h3>{app.name}</h3>
                    <span className="powerapps-where">{app.where}</span>
                  </div>
                  <p>{app.description}</p>
                </article>
              ))}
            </div>
          </TabsPanel>
        ))}
      </Tabs>

      <div className="powerapps-surfaces" aria-label="Where Powerapps appear">
        <span className="powerapps-surfaces-label">Six native surfaces</span>
        <ul>
          {SURFACES.map((surface) => (
            <li key={surface}>{surface}</li>
          ))}
        </ul>
      </div>

      <div className="powerapps-pillars">
        {PILLARS.map((pillar) => (
          <article key={pillar.title} className="powerapps-pillar">
            <span className="plan-badge">{pillar.badge}</span>
            <h3>{pillar.title}</h3>
            <p>{pillar.body}</p>
          </article>
        ))}
      </div>

      <div className="powerapps-foot">
        <p>
          In preview and off by default on self-hosted deployments (set <code>APPS=on</code> on
          Cloudflare Workers Paid).
        </p>
        <a
          className="guide"
          href="https://github.com/powerboxemail/powerbox/blob/main/docs/powerapps.md"
        >
          Read the Powerapps guide <span aria-hidden="true">↗</span>
        </a>
      </div>
    </div>
  )
}
