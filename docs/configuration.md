# Configuration

## Environment files

powerbox's environment files live in `apps/web/`; relay files live in `apps/relay/`. Each committed `.example` file is a template. The real files are git-ignored.

| File                     | Used by                          | Contains                                     |
| ------------------------ | -------------------------------- | -------------------------------------------- |
| `.env`                   | Local dev server (`npm run dev`) | Local Worker variables and secrets           |
| `.env.cloudflare`        | `npm run wrangler` and scripts   | Wrangler's Cloudflare API token and account  |
| `.env.secrets`           | `npm run secrets:push`           | Production Worker secrets to upload          |
| `apps/relay/.env.<name>` | `npm run relay:deploy -- <name>` | One relay's Wrangler credentials and secrets |

`npm run setup:local` creates `.env` for you. Copy the other two from their `.example` files.

## Worker variables

Set public values as `vars` in `apps/web/wrangler.jsonc`, and secrets with `npm run secrets:push`.

| Name                 | Kind   | Required  | Description                                                                                                                                                              |
| -------------------- | ------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BETTER_AUTH_URL`    | var    | yes       | Exact origin of the app, such as `https://inbox.example.com`. Changes from other origins are rejected.                                                                   |
| `OWNER_EMAIL`        | var    | yes       | The only email allowed to claim and sign in to the workspace.                                                                                                            |
| `WORKER_NAME`        | var    | no        | Worker name that routing rules target. Defaults to `powerbox`.                                                                                                           |
| `APPS`               | var    | no        | Set to `on` to turn on [Powerapps](powerapps.md), which are in preview. Off by default.                                                                                  |
| `LLM_URL`            | var    | no        | OpenAI-compatible chat service for apps, used in place of Workers AI. Message text is sent to it. See [Powerapps](powerapps.md#using-another-model).                     |
| `LLM_MODEL`          | var    | no        | The model's name at `LLM_URL`.                                                                                                                                           |
| `LLM_CODE_MODEL`     | var    | no        | Optional builder model on the compatible service. Defaults to `LLM_MODEL`. |
| `OPENROUTER_API_KEY` | secret | no        | Server-side API key for OpenRouter. |
| `OPENROUTER_MODEL`   | var    | no        | Chat model ID for OpenRouter. Select the provider under Apps → Workspace. |
| `OPENROUTER_CODE_MODEL` | var | no        | Optional OpenRouter builder model. Defaults to `OPENROUTER_MODEL`. |
| `LLM_API_KEY`        | secret | no        | The key for `LLM_URL`.                                                                                                                                                   |
| `MAIL_DOMAINS`       | var    | no        | Domains to connect at startup, as `domain=zone` pairs. Use `local` as the zone to simulate a domain. Domains are normally added in Settings.                             |
| `BETTER_AUTH_SECRET` | secret | yes       | Session signing key, at least 32 characters. Keep it stable.                                                                                                             |
| `SETUP_KEY`          | secret | first run | Claims the workspace at `/setup` and resets a forgotten password. At least 32 characters.                                                                                |
| `CF_API_TOKEN`       | secret | no        | Lets powerbox configure Email Routing, Email Sending and DNS for the main account. You can instead paste a token in Settings. See [Domains](domains.md#automatic-setup). |
| `CF_ACCOUNT_ID`      | var    | no        | The main account's ID. Limits its zone lookups, and identifies the account powerbox runs on so it never gets a relay. Otherwise powerbox works this out from its URL.    |
| `VAULT_KEY`          | secret | no        | Key for encrypting extra accounts' relay secrets and API tokens in D1. Defaults to `BETTER_AUTH_SECRET`. Changing either key makes stored credentials unreadable.        |

## Wrangler credentials

`.env.cloudflare` holds:

| Name                    | Description                                        |
| ----------------------- | -------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Token Wrangler uses to deploy and manage resources |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account ID                         |

Values already set in your shell take precedence over the file.

## Bindings

Defined in `apps/web/wrangler.jsonc`:

| Binding | Type           | Purpose                                                                                       |
| ------- | -------------- | --------------------------------------------------------------------------------------------- |
| `DB`    | D1             | Message index, addresses, domains, sessions                                                   |
| `MAIL`  | R2             | Raw MIME of every received message                                                            |
| `EMAIL` | Send Email     | Outgoing mail through Email Sending                                                           |
| `LIVE`  | Durable Object | Tells open tabs about new mail and changes at once. Without it, tabs refresh every 45 seconds |

## npm scripts

Run these from the repository root.

| Script                           | Description                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------- |
| `npm run dev`                    | Start the local dev server on port 3000                                         |
| `npm run setup:local`            | Create `apps/web/.env` and apply local migrations                               |
| `npm run db:local`               | Apply migrations to the local D1 database                                       |
| `npm run db:remote`              | Apply migrations to the production D1 database                                  |
| `npm run build`                  | Build the client and Worker                                                     |
| `npm run check`                  | Build and typecheck                                                             |
| `npm test`                       | Run all tests                                                                   |
| `npm run deploy`                 | Build and deploy the Worker                                                     |
| `npm run wrangler -- <args>`     | Run the project's Wrangler with `.env.cloudflare`                               |
| `npm run secrets:push [-- file]` | Upload secrets from `.env.secrets` or another file. Add `--dry-run` to preview  |
| `npm run relay:deploy -- <name>` | Deploy a relay with `apps/relay/.env.<name>`. Add `--dry-run` to check the file |
| `npm run relay -- <name> <args>` | Run Wrangler against that relay, for example `tail`                             |

## Relay settings

Each extra Cloudflare account has one file, `apps/relay/.env.<name>`, copied from the account page in powerbox. See [Multiple Cloudflare accounts](multiple-accounts.md).

| Name                    | Description                                                               |
| ----------------------- | ------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | Wrangler token for that account (Workers Scripts edit)                    |
| `CLOUDFLARE_ACCOUNT_ID` | That account's ID                                                         |
| `RELAY_WORKER`          | Worker name on that account. Defaults to `powerbox-relay`                 |
| `RELAY_ID`              | Relay ID from powerbox. Uploaded as a secret                              |
| `RELAY_SECRET`          | Relay secret from powerbox. Uploaded as a secret                          |
| `POWERBOX_URL`          | Your powerbox origin, the same as `BETTER_AUTH_URL`. Uploaded as a secret |
| `FALLBACK_FORWARD`      | Optional verified address for mail powerbox can't take                    |
