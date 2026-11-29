# Getting started

This guide runs Powerbox on your machine. Wrangler simulates the D1 database, the R2 bucket and the mail bindings, so you don't need a Cloudflare account yet.

## Requirements

- Node 22.21 or later
- npm 10 or later
- macOS, Linux or Windows (WSL)

## Install and run

From the repository root:

```sh
npm ci
npm run setup:local
npm run dev
```

`setup:local` does two things once:

1. It creates `apps/web/.env` with a fresh session secret and setup key. It never overwrites an existing file.
2. It applies the database migrations to the local D1 database.

Local data lives in `apps/web/.wrangler/` and persists between runs. Delete that folder to start over.

## Claim the workspace

1. Open <http://localhost:3000/setup>.
2. Enter the `OWNER_EMAIL` and `SETUP_KEY` from `apps/web/.env`, and choose a password of at least 12 characters.

Each installation has exactly one owner. Only that email address can sign up, and only with the setup key. Once the owner exists, `/setup` closes.

Forgot the password? Open **Forgot password?** on the sign-in page and use the same setup key.

## Add a simulated domain and address

`apps/web/.env` contains `MAIL_DOMAINS=powerbox.test=local`. The value `local` marks a simulated domain: every DNS check passes, and nothing is sent to Cloudflare.

1. Open **Settings**, then **powerbox.test**.
2. Under **Addresses**, add `hello` and, if you like, a sender name.

To simulate more domains, list them separated by commas and restart the dev server:

```sh
MAIL_DOMAINS=powerbox.test=local,acme.test=local
```

You can also connect a real public domain from **Settings → Domains → Connect**. Without a Cloudflare API token, Powerbox checks its public DNS and shows the records to add. See [Domains](domains.md).

## Send yourself a test message

While `npm run dev` is running, Wrangler accepts simulated incoming mail at a local endpoint:

```sh
printf 'From: Maya <maya@example.net>\r\nTo: hello@powerbox.test\r\nSubject: Hello\r\nMessage-ID: <1@example.net>\r\n\r\nIt works!\r\n' > /tmp/hello.eml
curl -X POST "http://localhost:3000/cdn-cgi/handler/email?from=maya@example.net&to=hello@powerbox.test" \
  --data-binary @/tmp/hello.eml
```

The message shows up in the inbox within a few seconds. Outgoing mail in local development goes to Wrangler's simulated send binding, not to real recipients.

## Checks and tests

```sh
npm run check   # build and typecheck
npm test        # interface, SQLite and Worker integration tests
npm audit
```

The Worker integration test runs the production build in Miniflare. It covers owner sign-up, sessions, origin checks, multiple domains, catch-all, address scoping, attachments and drafts.

## Project layout

```text
apps/web/            TanStack Start app and Cloudflare Worker
  migrations/        D1 SQL migrations, applied in filename order
  scripts/           setup, Wrangler and secrets helpers
  src/routes/        app screens (inbox, reader, compose, settings, domains)
  src/server/        API, auth, mail processing and Cloudflare integration
  src/ui/            shared UI: brand, themes, toasts, domain widgets
  tests/             node:test suites
packages/storage/    D1 and SQLite storage adapters
docs/                these guides
```

Next: [Deploy to Cloudflare](deployment.md).
