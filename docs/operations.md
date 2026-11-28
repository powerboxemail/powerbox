# Operations

## Migrations

SQL migrations live in `apps/web/migrations` and are applied in filename order. Wrangler records which ones have run.

```sh
npm run db:local    # local development
npm run db:remote   # production
```

Always migrate before you deploy new code.

### Upgrading to Powerapps

Migration `0010_powerapps.sql` rebuilds the `messages` table to add the Quarantine folder. Existing mail, threads and search are kept. Before deploying this version:

1. To use apps, move the account to the Workers Paid plan; the Worker Loader that runs them needs it. On the Free plan this version deploys with apps turned off.
2. Create the queue and the knowledge index:

   ```sh
   npm run wrangler -- queues create powerbox-apps
   npm run wrangler -- vectorize create powerbox-knowledge --dimensions=1024 --metric=cosine
   ```

3. Run `npm run db:remote`, then `npm run deploy`.

Back up first (see below). The rebuild copies every message row once.

## Backups

Your mail lives in two places, and a backup needs both:

- **D1** holds the index, addresses, domains and accounts.
- **R2** holds every original message and its attachments.

A D1 export alone doesn't include the raw mail.

```sh
npm run db:export -w @powerbox/web -- powerbox.sql
```

Use this script rather than plain `wrangler d1 export`. Wrangler won't export a database that contains virtual tables, and the search index is one. The script drops the index, exports, and then always rebuilds it. While it runs, mail keeps arriving, but search may miss messages for a minute. If the rebuild ever fails, rerun it with `npm run wrangler -- d1 execute DB --remote --file scripts/sql/search-create.sql`.

D1 Time Travel also lets you restore the database to any minute in the last 30 days without an export (`wrangler d1 time-travel`).

Extra accounts' relay secrets and API tokens in D1 are encrypted with `VAULT_KEY`, or `BETTER_AUTH_SECRET` if that isn't set. Keep that key with your backups, or a restored database can't use them; you would then re-enter the tokens and rotate each relay secret.

Copy the R2 bucket with any S3-compatible tool, using R2 API credentials, or with Cloudflare's R2 data migration. Store backups and deployment secrets separately. Test a restore into a separate installation before you rely on it.

## Monitoring

- **Worker logs:** Workers & Pages → powerbox → Logs. Powerbox logs unexpected API errors without message content.
- **Email Routing:** each zone's Email → Email Routing → Activity shows deliveries to the Worker and any rejections.
- **Email Sending:** Email → Email Sending → Activity shows outgoing deliveries and bounces.
- **Relays:** each account page shows when the relay last delivered mail. Stream a relay's logs with `npm run relay -- <name> tail`.

## Troubleshooting

### Mail doesn't arrive

1. Open the domain in **Settings** and select the refresh button. Fix any **Receive mail** check that fails.
2. Make sure the address exists and is on, or that catch-all is on.
3. In Email Routing → Activity, look for a rejection. "Unknown mailbox" means the address isn't set up in Powerbox.
4. Make sure the routing rule targets the Worker named in `WORKER_NAME`.

### Sending fails or messages stay in Outbox

1. Check the domain's **Send mail** step. Every check should be Ready.
2. On the free plan, Email Sending only delivers to verified destination addresses.
3. For an Outbox entry, check Email Sending → Activity before sending again. It may have been delivered.

### A relay check fails

For a relay Powerbox deployed, select **Deploy again** on the account page first. That fixes most of these.

| Check fails            | Fix                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| API token              | The token expired, was revoked or lacks a permission named in the message. Paste a new one on the account page.     |
| Relay: unreachable     | Check the relay URL. Open it in a browser: it should say `Powerbox relay`.                                          |
| Relay: not answering   | A new relay can take a minute to appear on `workers.dev`. Check again shortly.                                      |
| Relay: signature       | The relay has an old ID or secret. Deploy it again, or copy the settings file and run `npm run relay:deploy`.       |
| Relay: old secret      | A rotation isn't finished. Deploy the relay again. The old secret keeps working until then.                         |
| Relay: error 1042      | The relay runs on the same account as Powerbox. Remove it and add that account's token to the main account instead. |
| Relay: missing secrets | The relay was deployed without its secrets. Deploy it again.                                                        |
| Powerbox address       | The relay delivers to a different Powerbox URL, for example after `BETTER_AUTH_URL` changed. Deploy it again.       |
| Relay to Powerbox      | The relay can't reach Powerbox, for example because Cloudflare Access blocks `/api/relay/*`.                        |

If an account page says a stored credential can't be decrypted, `BETTER_AUTH_SECRET` or `VAULT_KEY` changed. Restore the old value, or re-enter the account's API token and rotate its relay secret.

### "Origin mismatch"

`BETTER_AUTH_URL` must exactly match the URL in your browser, including `https://` and with no trailing path.

### "Cloudflare: …" errors on the domain page

The `CF_API_TOKEN` is missing a permission or zone. Update the token's permissions, then push it again with `npm run secrets:push`.

### An app isn't doing anything

Open it on the Apps page:

- **Mode.** Is it on, and not in Dry run?
- **Activity → Recent runs.** Errors and the app's log lines are listed here. An app that fails 20 times in a row is switched off and you get a notification.
- **Pause.** Check that the Apps page doesn't say **All apps paused**.

Apps that use Workers AI stop calling it once they reach their daily limit, set under **Overview → Limits**.

### Locked out

Powerbox allows exactly one account, for `OWNER_EMAIL`, so there is no in-app password reset. To recover:

1. Delete the account: `npm run wrangler -- d1 execute powerbox --remote --command "DELETE FROM user"`. Its sessions go with it.
2. Set a new `SETUP_KEY` with `npm run secrets:push` or `npm run wrangler -- secret put SETUP_KEY`.
3. Claim the workspace again, then delete the setup key.

Messages, addresses and domains are kept.
