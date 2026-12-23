# Architecture

## Overview

powerbox is a single Cloudflare Worker with these entry points:

- **`fetch` for `/api/*`:** a JSON API for the app.
- **`fetch` for everything else:** the TanStack Start web app.
- **`email`:** incoming mail from Cloudflare Email Routing.
- **`queue`:** background work for [Powerapps](powerapps.md): apps that don't gate mail, knowledge indexing and learning from your edits.
- **`scheduled`:** every 5 minutes, snoozed mail that's due comes back and Trash older than 30 days is deleted, then app schedules run; hourly, app housekeeping such as expiring quarantined mail.
- **`AppHost` and `AppEgress`:** entrypoints that each app's Dynamic Worker calls back into, for its capabilities and its network access.

```text
                ┌──────────────────────── Cloudflare ────────────────────────┐
Sender ──SMTP──►│ Email Routing ──► Worker.email ──► D1 messages + R2 raw MIME │
                │                                                             │
Browser ◄──────►│ Worker.fetch ──► /api/* (auth, mail, domains)               │
                │      │                                                      │
                │      └─► EMAIL binding ──► Email Sending ──SMTP──► Recipient │
                └─────────────────────────────────────────────────────────────┘
```

## Code layout

| Path                                | Responsibility                                                   |
| ----------------------------------- | ---------------------------------------------------------------- |
| `apps/web/src/worker.ts`            | Worker entry: routes API and app requests, adds security headers |
| `apps/web/src/server/edition.ts`    | The `Edition` contract: how a deployment finds workspaces and signs people in |
| `apps/web/src/self-hosted.ts`       | The self-hosted edition, which core code imports as `#edition`   |
| `apps/web/src/client-edition.ts`    | What an edition adds to the screens, imported as `#edition/client` |
| `apps/web/src/server/api.ts`        | API dispatcher: validation, origin and size checks, endpoints    |
| `apps/web/src/server/access.ts`     | Better Auth setup, owner-only sessions, setup-key sign-up        |
| `apps/web/src/server/mail.ts`       | Receiving (parse, store, thread) and idempotent sending          |
| `apps/web/src/server/domains.ts`    | DNS checks, routing rules, DNS records, config locks             |
| `apps/web/src/server/cloudflare.ts` | Cloudflare API client with timeouts and retries; relay deploys   |
| `apps/web/src/server/transport.ts`  | Mail transport adapter for the Email Sending binding             |
| `apps/web/src/server/accounts.ts`   | Cloudflare accounts, relay deploys, rotation, transport, checks  |
| `apps/web/src/server/relay.ts`      | Signed endpoints that relays call to deliver mail                |
| `apps/web/src/server/vault.ts`      | AES-GCM encryption for stored relay secrets and API tokens       |
| `apps/relay`                        | Relay Worker. Its build bundles it so powerbox can deploy it     |
| `packages/relay-protocol`           | Request and response signing shared by powerbox and the relay    |
| `packages/storage`                  | Storage adapter for D1 and Node's SQLite (used in tests)         |
| `packages/powerapps`                | Powerapps contract, the runtime loaded into each app, built-in apps |
| `apps/web/src/server/apps`          | App dispatch, effects and undo, permissions, knowledge, builder  |
| `apps/web/src/routes`               | App screens, rendered in the browser with route loaders          |
| `apps/web/src/ui`                   | Brand, themes, toasts, inbox switcher and domain widgets         |

## Rendering and navigation

The sign-in page renders on the server. Everything behind it, including the inbox, reader, compose and settings, uses `ssr: false` and renders only in the browser.

TanStack Router loaders fetch data for each route. After you sign in, the app loads every folder in the background, preloads links when you hover or touch them, and shows cached data right away while it refreshes in the background. It also refreshes when the tab regains focus and every 45 seconds.

UI controls come from `@ui-sdk/react`, which provides keyboard, focus and ARIA behavior. Styling is plain CSS with theme tokens, using `light-dark()` and one `data-theme` attribute per palette.

## Data model

| Table                                                      | Purpose                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `accounts`                                                 | Cloudflare accounts, encrypted relay secrets and tokens, relay status      |
| `audit_log`                                                | Changes made to each Cloudflare account, and by whom                       |
| `audit_events`                                             | The audit log: who did what, from where. Append-only for a year            |
| `scheduled_sends`                                          | Drafts set to go out later: when, retries and the last failure             |
| `domains`                                                  | Connected domains, their account, zone IDs, catch-all and DNS checks       |
| `addresses`                                                | Addresses, sender names, source (`manual` or `catch-all`) and on/off       |
| `messages`                                                 | Index of received and sent mail: folder, flags, thread and R2 key          |
| `messages_fts`                                             | FTS5 search index of subject, sender, recipient and body; kept by triggers |
| `drafts`                                                   | Drafts, each with a version so concurrent edits are detected               |
| `uploads`                                                  | Files attached to drafts, stored in R2 under `uploads/`                    |
| `trusted_senders`                                          | Senders whose remote images load automatically (through the proxy)         |
| `config_leases`                                            | Short locks that stop two Cloudflare changes from overlapping              |
| `message_labels`, `message_notes`                          | Labels on messages, and banners apps add to them                           |
| `muted_threads`, `blocked_senders`                         | Muted conversations, and addresses or `@domains` whose mail goes to Trash   |
| `apps`, `app_versions`                                     | Installed apps: manifest, code, mode, permissions, addresses, settings     |
| `app_activity`, `app_runs`, `app_usage`                    | Every effect (with undo data), every handler run, and daily usage          |
| `app_storage`, `app_memory`, `app_drafts`                  | Apps' own data, the lessons they follow, and drafts they wrote             |
| `app_sources`, `app_chunks`, `app_chunks_fts`              | App knowledge: sources, passages and their keyword index                   |
| `app_notifications`, `app_panel_cache`, `app_builds`, `app_config` | Notifications, cached panel cards, builder sessions, workspace settings |
| `user`, `session`, `account`, `verification`, `rate_limit` | Better Auth tables                                                         |

Every received message is stored whole in R2 under `mail/<address>/<sha256>`. D1 holds the parsed index and up to 240,000 characters of body text. The first 64k characters of that go into the `messages_fts` search index. It uses prefix indexes, so results can appear while you type, and folds accents. Triggers on `messages` keep it current on every insert, update and delete. Search operators become indexed SQL filters. Every user term is quoted as an FTS string, so search input can never act as FTS or SQL syntax.

## Receiving

1. Email Routing calls the Worker's `email` handler with the envelope recipient. For an extra account, the relay posts the raw message to `/api/relay/inbound` instead, signed. Either way, the domain must belong to the account the mail arrived through.
2. If the address is unknown, powerbox accepts it only when its domain has catch-all on, and then creates the address.
3. Messages over 8 MiB, or that can't be parsed, are rejected.
4. The raw message goes to R2. Gate apps then see it and may send it to Quarantine or Archive; each gets four seconds and failures are ignored.
5. The index goes to D1, in the folder the gate chose. Replies join their thread by `In-Reply-To`. Mail from a blocked sender goes to Trash instead, without running any app; a reply in a muted conversation goes to Archive; a reply in a snoozed conversation brings it back to the inbox. Other apps run afterwards, through the queue.
6. Delivery is idempotent: the message ID is a hash of the raw bytes, so a retried delivery doesn't create a duplicate, and apps don't see it twice.

## Sending

1. Compose saves the draft, then posts it to `/api/send`.
2. powerbox records an Outbox entry marked `submitting` before calling Email Sending. A second request with the same draft ID can't submit again.
3. Domains on the main account send through the `EMAIL` binding. Domains on extra accounts send through their relay's signed `/v1/send` endpoint.
4. On success the entry moves to Sent, with Cloudflare's message ID. If the relay proves nothing was sent, the entry is released so the draft can be sent again. If the result is unclear, it stays in Outbox as `unconfirmed`.

## Security model

- **One owner.** Only `OWNER_EMAIL` can sign up, only with `SETUP_KEY`, and only while no account exists. The same key resets a forgotten password. Every API call except sign-in, setup and recovery checks the session and the owner.
- **Origin checks.** State-changing requests must be JSON from exactly `BETTER_AUTH_URL`.
- **Size limits.** JSON request bodies are capped at about 1.2 MB. Attachments stream to R2 and are limited to 18 MB per message.
- **HTML mail.** Received HTML is sanitized on the server with HTMLRewriter (allowlisted tags and attributes, CSS decoded before checks), then shown in an iframe sandbox without `allow-scripts`, under a CSP that only allows same-origin images and inline styles. Remote images load only on request, from trusted senders, or when the reader set them to always show, through a session-protected, HMAC-signed image proxy. Tracking pixels are always removed. The composer sanitizes pasted and loaded HTML in an inert document, and the server sanitizes again before sending.
- **Safe downloads.** Attachments and raw messages are served as `application/octet-stream` with `Content-Security-Policy: sandbox`.
- **Headers.** App pages send `X-Frame-Options: DENY`, `nosniff`, `no-referrer` and a restrictive CSP.
- **Rate limits.** Better Auth limits authentication attempts by client IP, stored in D1.
- **Scoped tokens.** `CF_API_TOKEN` is optional, and DNS changes never overwrite existing records.
- **Apps.** Each app runs in its own Dynamic Worker. Its only binding is `AppHost`, whose props name the app, and it can only reach the hosts it declared, through `AppEgress`. Every capability call and effect is checked against the permissions and addresses the owner granted. See [Powerapps](powerapps.md#safety-rules).
- **Relays.** Relay traffic is signed both ways with HMAC-SHA256 and replay-limited by timestamp. Extra accounts' credentials are encrypted at rest. See [Multiple Cloudflare accounts](multiple-accounts.md#security).

## Editions

Core code doesn't decide how many workspaces a deployment hosts or how people sign in. It asks the edition, which it imports as `#edition`. In this repository that's the self-hosted edition in `apps/web/src/self-hosted.ts`: one owner, and one workspace that is the Worker itself, with its own bindings and secrets.

Every entry point asks the edition for the workspace it serves, then runs with that workspace's settings:

| Entry point             | How it finds the workspace                                 |
| ----------------------- | ---------------------------------------------------------- |
| `fetch` for `/api/*`    | From the request (`edition.workspace({ request })`)        |
| `email`                 | From the envelope sender and recipient                     |
| `queue`                 | From the `workspace` ID each queued job is tagged with     |
| `scheduled`             | Runs housekeeping in every workspace (`edition.workspaces`) |
| `AppHost`               | From the `workspace` ID in the props the app was loaded with |

Signing in (`/api/auth/*`) and checking who's signed in also go through the edition. The edition says whether the person is an admin. Only admins can change the workspace's domains, addresses, Cloudflare accounts and apps (see `apps/web/src/server/roles.ts`). In the self-hosted edition the owner is the only person, and an admin. An edition can also limit how many domains, addresses and apps a workspace has (`edition.limits`). The self-hosted edition sets no limits. Another build can map `#edition` to its own module, for example with a Vite alias, without changing core code. It must give each workspace bindings that see only that workspace's data, and set `WORKSPACE_ID` when the Worker hosts more than one.

An edition can also extend powerbox. The self-hosted edition adds none of these:

| Extension               | What it adds                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `edition.api`           | Endpoints under `/api/edition/`. powerbox checks the session, and the origin and size of POSTs, first.        |
| `edition.apps`          | App permissions, built-in apps, builder guidance, and a check for what a manifest `contributes`.             |
| `edition.apps.runtime`  | An `edition.js` module every app Worker loads. It can add to `pb` and handle `edition` events by name.       |
| `#edition/client`       | Stylesheets, pages in Settings, a sidebar section, actions in the account row, a phone tab, pages under `/x/`, a conversation panel, an overlay above every page, tools in the composer, and where powerbox opens. |

Editions run apps only through `apps/web/src/server/apps/public.ts`. Without an edition that supports it, an app whose manifest `contributes` anything is refused.

## Adapters

Mail transport (`MailTransport`) and storage (`Store`) are small interfaces. The Cloudflare transport and the D1 store are the current implementations, and the SQLite store runs the tests. A new provider implements the same interface without changing the API or UI.
