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
- **Fast search and keyboard control.** Full-text search shows highlighted results as you type, with `from:`, `subject:`, `has:attachment`, `is:unread`, date and folder operators. Gmail-style shortcuts (`C`, `/`, `J`/`K`, `E`, `R`, `G` then `I`…) cover the whole app, and you can rebind any of them.
- **Catch-all and per-address identities.** Accept mail for any address on a domain, give each address its own sender name, and turn addresses off without losing their mail.
- **Fast app interface.** The inbox renders entirely in the browser. Folders load in the background so navigation feels instant. Phones get a bottom tab bar, full-screen reader and compose sheet.
- **Themes.** Light, dark or system mode, with seven palettes: Cobalt, Amethyst, Ocean, Forest, Ember, Rose and Graphite.
- **Secure by default.** One owner account with Better Auth sessions, origin checks on every change, a private R2 bucket, sandboxed attachment downloads and guarded outbound sends that never submit twice.
- **Powerapps (preview, off by default).** Add features as sandboxed apps on your own account: Scam Shield quarantines phishing before it reaches you, Business Auto-reply answers customers from your website and documents and learns from your edits, and more. Describe a new app and the builder writes, checks and tests it with Workers AI. Every action is permission-checked, logged and undoable.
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

## Native Desktop & Mobile (`powerbox-core`)

Zero Electron overhead. Native clients share [`crates/powerbox-core`](crates/powerbox-core) (SQLite + FTS5 instant offline search, v1 delta sync, OAuth 2.0 PKCE, offline outbox queue, and live WebSocket presence) and work with both Powerbox Cloud and self-hosted servers:

- **macOS Desktop (Rust + GPUI):** `cargo run -p powerbox-desktop` or build a release `Powerbox.app` bundle via `./apps/desktop/scripts/bundle-macos.sh`.
- **iOS (SwiftUI) & Android (Jetpack Compose):** [`crates/powerbox-uniffi`](crates/powerbox-uniffi) generates Swift and Kotlin bindings into [`apps/ios`](apps/ios) and [`apps/android`](apps/android) via `./crates/powerbox-uniffi/scripts/generate-bindings.sh`.

## Email API, Signed Webhooks & Scoped MCP Server

Create address-scoped API keys (`read-only`, `draft-only`, or `send-guarded` with recipient allowlists, daily quotas, and audit logs) under **Settings → API & MCP**:

- **TypeScript SDK (`@powerbox/sdk`):** Send mail with `Idempotency-Key`, read/search threads, create drafts, and verify HMAC-SHA256 webhook signatures (`X-Powerbox-Signature`).
- **MCP Server (`@powerbox/mcp` & hosted `/api/v1/mcp`):** Connect Claude, Cursor, or T3 Code to `search_messages`, `list_unread`, `read_thread`, `extract_verification_code`, `create_draft`, `reply_message`, `send_email`, and `label_or_archive`.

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

| Guide                                          | What it covers                                 |
| ---------------------------------------------- | ---------------------------------------------- |
| [Getting started](docs/getting-started.md)     | Local setup, simulated domains, tests          |
| [Deployment](docs/deployment.md)               | Cloudflare resources, secrets, first sign-in   |
| [Domains](docs/domains.md)                     | Connecting domains, DNS records, catch-all     |
| [Powerapps](docs/powerapps.md)                 | Built-in apps, the builder, safety rules       |
| [Multiple accounts](docs/multiple-accounts.md) | Domains from other Cloudflare accounts         |
| [Using powerbox](docs/using-powerbox.md)       | Inboxes, compose, themes, mobile               |
| [Configuration](docs/configuration.md)         | Environment files, variables and npm scripts   |
| [Architecture](docs/architecture.md)           | Code layout, data model, security model        |
| [Operations](docs/operations.md)               | Migrations, backups, upgrades, troubleshooting |

## Contributing

Issues and pull requests are welcome. Before you open a pull request, run:

```sh
npm run check
npm test
npm audit
```

## License

[Apache License 2.0](LICENSE)
