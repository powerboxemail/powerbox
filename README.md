<p align="center">
  <img src="assets/icon.svg" width="72" height="72" alt="powerbox logo">
</p>

<h1 align="center">powerbox</h1>

<p align="center">
  A private, self-hosted email inbox that runs entirely on your Cloudflare account.
</p>

<p align="center">
  <a href="docs/getting-started.md">Getting started</a> ·
  <a href="docs/deployment.md">Deploy</a> ·
  <a href="docs/domains.md">Domains</a> ·
  <a href="docs/README.md">All docs</a>
</p>

---

powerbox is a modern inbox for the domains you own. Cloudflare Email Routing delivers incoming mail to a Worker. powerbox stores it in your own D1 database and R2 bucket, and you reply through Cloudflare Email Sending. You don't need a mail server, and no third party ever holds your mail.

<p align="center">
  <img src="docs/images/inbox-desktop.png" width="720" alt="powerbox on desktop: one inbox for two domains, with a conversation open">
</p>

## Features

- **Every domain in one place.** Connect any number of domains and subdomains, each with many addresses. Read them together in one inbox, or filter by domain or address.
- **Many Cloudflare accounts.** Paste a token and powerbox deploys a small signed relay Worker to that account, then carries its domains' mail to and from your inbox. Updates, secret rotation and removal are one click each. The account powerbox runs on needs no domains.
- **Guided domain setup.** powerbox checks DNS live and walks you through receiving, sending, DMARC and TLS reporting. With an API token it turns on Email Routing, Email Sending and DNS records for you.
- **Rich, private mail.** HTML mail is cleaned on the server and shown in a sandbox. Remote images and trackers are blocked until you allow them, and then load through a private proxy. Write with formatting, inline images, attachments, Cc and Bcc, signatures and as many autosaved drafts as you like.
- **Conversations you can act on.** Mail is grouped into conversations. Right-click or long-press for everything: archive, snooze, mute, label, report spam, block the sender, print, view source or delete. Select many at once, undo nearly anything, and reply, reply all or forward any message, inline in the conversation. Trash empties itself after 30 days.
- **Fast search and keyboard control.** Full-text search shows highlighted results as you type, with `from:`, `subject:`, `has:attachment`, `is:unread`, date and folder operators. `⌘K` opens quick actions, one search over folders, settings and things to do. Gmail-style shortcuts (`C`, `/`, `J`/`K`, `E`, `R`, `G` then `I`…) cover the whole app, and you can rebind any of them.
- **Catch-all and per-address identities.** Accept mail for any address on a domain, give each address its own sender name, and turn addresses off without losing their mail.
- **Fast app interface.** The inbox renders entirely in the browser. Folders load in the background so navigation feels instant. Phones get a bottom tab bar, full-screen reader and compose sheet.
- **Themes.** Light, dark or system mode, with seven palettes: Cobalt, Amethyst, Ocean, Forest, Ember, Rose and Graphite.
- **Secure by default.** One owner account with Better Auth sessions, origin checks on every change, a private R2 bucket, sandboxed attachment downloads and guarded outbound sends that never submit twice.
- **Powerapps (preview, off by default).** Extend your inbox with sandboxed apps on your own Cloudflare account — 17 built-in apps, six native UI surfaces (Home dashboard, sidebar pages, message panels, list chips, compose tools, floating panels), a built-in Powerapps Studio IDE, BYO AI providers (Workers AI, OpenRouter, OpenAI-compatible), human-approved MCP agent drafts, live monitoring, and one-click workspace shutoff. See [Powerapps](#powerapps) below.
- **Built to extend.** Storage and mail transport sit behind small adapters, so other providers can be added later.

<p align="center">
  <img src="docs/images/phone-inbox.png" width="260" alt="powerbox inbox on a phone">
  &nbsp;&nbsp;
  <img src="docs/images/phone-conversation.png" width="260" alt="A conversation on a phone">
</p>

## Quick start

You need Node 22.21 or later and npm.

```sh
npm ci
npm run setup:local
npm run dev
```

Open <http://localhost:3000/setup> and sign up with the owner email and setup key from `apps/web/.env`. A simulated domain, `powerbox.test`, is ready for you to add addresses to.

### One-command self-host deploy & diagnostics

```sh
npm run init                    # Provisions D1, R2, secrets, migrations & Worker deploy
npm run doctor                  # Verifies Node, wrangler.jsonc, and 0600 secret permissions
npm run dns -- acme.dev --verify
```

## Powerapps

powerbox ships with an optional, sandboxed plugin platform (**off by default** — set `APPS=on` on Cloudflare Workers Paid). Every app runs inside its own [Cloudflare Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/) and never touches your database or mailbox directly; handlers only return declarative **effects** (`label`, `move` to Quarantine, `draft`, `reply`, `annotate`, `notify`, `warn` before send) that powerbox validates against granted permissions and allowed network hosts, logs, and makes undoable.

<p align="center">
  <img src="docs/images/powerapps-home.png" width="720" alt="Powerbox Home dashboard with Mail Pulse, Daily Brief, To-do, Follow-up Reminders, and Open deals widgets">
</p>

<table>
  <tr>
    <td><img src="docs/images/powerapps-hub.png" alt="Powerbox Apps Hub with 17 installed Powerapps, 7-day telemetry, and MCP review queue"></td>
    <td><img src="docs/images/powerapps-studio.png" alt="Powerapps Studio IDE with agent chat, syntax-highlighted code editor, and MCP permission review"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Apps Hub</b> — 17 built-in apps, 7-day runs &amp; MCP proposals</sub></td>
    <td align="center"><sub><b>Powerapps Studio IDE</b> — chat, code editor &amp; permission review</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/powerapps-detail.png" width="720" alt="Powerbox App Details showing Dry run, Draft, and Autopilot guardrails, surface switches, and Knowledge, Memory, Activity, and Code tabs">
</p>

### 17 built-in apps

- **Protect & triage:** **Scam Shield** (checks SPF/DKIM/DMARC, look-alike domains, changed bank details & mismatched links before the inbox), **Smart Labels** (plain-language sorting that learns from corrections), **Alias Guard** (flags leaked catch-all addresses), **Newsletter Digest** (daily summary outside your inbox), **Sign-in Codes** (extracts OTP codes onto list chips & message headers).
- **Write & reply:** **Business Auto-reply** (answers customers from your website, PDFs, and past edits — Drafts first or guarded Autopilot), **Writing Helper** (spelling, tone, translation & inline reply drafting), **Saved Replies** (reusable `{name}` templates), **Send Check** (warns about missing attachments, blanks, or mistyped addresses before sending).
- **Track & focus:** **Daily Brief** (morning priority summary), **Receipts & Invoices** (extracts vendors, amounts & due dates from emails and PDFs into a CSV ledger), **Deals** (pipeline board with open totals & quiet-deal alerts), **Follow-up Reminders** (surfaces unanswered sent mail with ready-to-send drafts), **To-do** (inbox-connected checklist).
- **Signals & context:** **VIP Alerts** (powerbox, Telegram, Slack, Discord & webhook alerts), **Mail Rhythm** (arrival heatmap to find quiet focus hours), **People** (relationship history beside every thread).

### Surfaces, Studio IDE, AI providers & governance

- **Six native UI surfaces:** Customizable **Home** dashboard with arrangeable widgets, **sidebar app pages** with badges, **side panels** beside open messages, **message-list chips**, **compose tools**, and **floating widgets** you can keep open while reading or writing.
- **Powerapps Studio IDE (`/apps/build`):** Describe an app in chat or edit JavaScript with syntax highlighting, live validation, and dry-runs against recent mail — plus automatic version history and rollback.
- **Bring your own AI provider:** Share one workspace provider across apps, draft feedback, and the streaming builder — **Cloudflare Workers AI**, **OpenRouter**, or any **OpenAI-compatible** endpoint — with server-side credentials and no silent cross-provider fallback.
- **Human-approved MCP agent drafts:** Enable **Powerapps drafts** under **Settings → Developers** so authorized MCP agents (Claude Code, Cursor, T3 Code) can read `powerapps_guide` and submit drafts via `powerapps_create_draft`. Proposals start with all permissions unchecked and require an admin to review code and install.
- **One-click shutoff & monitoring:** Turn Powerapps off or back on for the entire workspace in one click while keeping incoming mail flowing and installed apps preserved. Inspect 7-day runs, failures, handler latency, waiting retries, and provider token usage under **Apps → Performance** (no prompts or message bodies recorded).

See [docs/powerapps.md](docs/powerapps.md) and [`packages/powerapps/src/GUIDE.md`](packages/powerapps/src/GUIDE.md) for setup, permissions, safety rules, and authoring.

## Email API, Signed Webhooks & Scoped MCP Server

Create address-scoped API keys (`read-only`, `draft-only`, or `send-guarded` with recipient allowlists, daily quotas, and audit logs) under **Settings → Developers** (or connect remote MCP clients over OAuth 2.1 + PKCE):

- **TypeScript SDK (in `packages/sdk`, not on npm yet):** Send mail now or later (`sendAt`) with `Idempotency-Key`, read/search threads, create drafts, and verify HMAC-SHA256 webhook signatures (`X-Powerbox-Signature`).
- **MCP server (`/api/v1/mcp` on your own powerbox):** Nothing to install. Connect Claude Code, T3 Code or Cursor over OAuth 2.1 + PKCE or scoped keys for mail search, reading, OTP extraction, drafts, attachments, scheduled send, triage, and optional admin Powerapps draft proposals (`powerapps_guide`, `powerapps_create_draft`).

Next steps:

- [Getting started](docs/getting-started.md): local development in detail.
- [Deploy to Cloudflare](docs/deployment.md): put your inbox online.
- [Connect domains](docs/domains.md): receive and send mail for your domains.

## How it works

```text
Sender ──► Cloudflare Email Routing ──► powerbox Worker ──► D1 (index) + R2 (raw mail)
                                              │
You ◄──── Browser app (TanStack Start) ◄──────┘
  └─────► Reply ──► Cloudflare Email Sending ──► Recipient
```

A single Cloudflare Worker serves the web app and the JSON API, and also receives routed email. See [Architecture](docs/architecture.md) for the details.

## Documentation

| Guide                                                  | What it covers                                 |
| ------------------------------------------------------ | ---------------------------------------------- |
| [Getting started](docs/getting-started.md)             | Local setup, simulated domains, tests          |
| [Deployment](docs/deployment.md)                       | Cloudflare resources, secrets, first sign-in   |
| [Domains](docs/domains.md)                             | Connecting domains, DNS records, catch-all     |
| [Powerapps](docs/powerapps.md)                         | Built-in apps, the builder, safety rules       |
| [Multiple accounts](docs/multiple-accounts.md)         | Domains from other Cloudflare accounts         |
| [Using powerbox](docs/using-powerbox.md)               | Inboxes, compose, themes, mobile               |
| [Configuration](docs/configuration.md)                 | Environment files, variables and npm scripts   |
| [Architecture](docs/architecture.md)                   | Code layout, data model, security model        |
| [Operations](docs/operations.md)                       | Migrations, backups, upgrades, troubleshooting |
| [Open source and cloud](docs/open-source-and-cloud.md) | What's here, and what the hosted version adds  |

## Contributing

Issues and pull requests are welcome. Before you open a pull request, run:

```sh
npm run check
npm test
npm audit
```

## License

[Apache License 2.0](LICENSE)
