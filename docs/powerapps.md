# Powerapps

Powerapps add features to powerbox. An app can:

- check mail before it reaches your inbox
- label and organize it
- answer customers from your website and documents
- remind you to follow up
- warn you before you send
- notify you on Telegram or Slack
- do anything else you can describe

powerbox comes with eight apps. The builder writes new ones from a conversation.

Every app runs in its own sandboxed [Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/) on your Cloudflare account. An app never touches your mailbox directly. It returns **effects**, such as "label this", "move to Quarantine" or "draft this reply". powerbox checks each effect against the permissions you granted, then applies it, logs it, and keeps what it needs to undo it.

Powerapps are in preview and **off by default**. To turn them on, set the `APPS` variable to `on` (see [Configuration](configuration.md)). While they're off, no app runs and the Apps page is hidden. Installed apps and their data are kept, so they carry on when you turn apps back on.

## Requirements

- **`APPS` set to `on`**.
- The **Workers Paid plan**, for the Worker Loader that runs apps.
- **Workers AI**, for apps that write, classify or summarize.
- A **Vectorize** index and a **queue**. Both are in `apps/web/wrangler.jsonc`; [Deployment](deployment.md#2-create-the-storage) shows how to create them.

powerbox deploys on either plan. On the Workers Free plan, Cloudflare refuses the Worker Loader binding, so `npm run deploy` deploys again without it: mail, search and everything else work as usual, apps are turned off, and the Apps page says why. Upgrade to Workers Paid and run `npm run deploy` again to turn apps on. Apps you installed before a downgrade are kept, and start again after the upgrade.

In local development (`npm run dev`), apps run in local Dynamic Workers. Workers AI always runs on Cloudflare, so apps that use it need the credentials in `apps/web/.env.cloudflare`. Vectorize isn't available locally, so knowledge search uses keywords only.

## Built-in apps

| App                  | What it does                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scam Shield          | Checks new mail before the inbox: failed SPF, DKIM and DMARC, look-alike domains, mismatched links, payment pressure, risky attachments. Quarantines what's risky and explains why. |
| Business Auto-reply  | Answers customer email from your website, documents and lessons. Writes drafts first; in Autopilot it replies to what it's confident about and flags the rest. |
| Follow-up Reminders  | Reminds you when nobody replies to mail you sent.                                                                                                     |
| Newsletter Digest    | Moves newsletters out of the inbox and posts one daily summary.                                                                                       |
| VIP Alerts           | Stars mail from chosen senders and alerts you in powerbox, Telegram, Slack, Discord or a webhook.                                                    |
| Sign-in Codes        | Shows one-time codes at the top of the message.                                                                                                       |
| Receipts & Invoices  | Reads vendor, amount and date into a ledger you can export as CSV, with a monthly summary.                                                            |
| Alias Guard          | For catch-all domains: warns when an address you gave one website starts getting mail from another.                                                  |

## Installing an app

Open **Apps** in the sidebar (on a phone, **Settings → Apps**), then choose an app under **Add an app**. You decide three things:

- **Permissions.** Untick anything you don't want it to do. It can't do anything you didn't grant.
- **Addresses.** All addresses, whole domains or single addresses. The app only sees and changes mail for these.
- **Mode:**
  - **Off.** Doesn't run.
  - **Dry run.** Runs and logs what it would do; nothing changes. Start here.
  - **Draft.** Acts, but replies become drafts that you send.
  - **Autopilot.** Acts and replies on its own, within the safety rules below.

Each app's page has:

| Tab       | What it shows                                                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview  | Mode, failures, two weeks of usage, global commands, **Test on recent mail**, and limits such as the confidence Autopilot needs and AI calls per day. |
| Settings  | The app's own settings, its permissions, its addresses, extra websites it may contact, and approved forwarding addresses.                       |
| Knowledge | Websites, pages, pasted text, PDF and Word files, and conversations the app can search.                                                           |
| Memory    | Lessons the app follows, and how much data it keeps.                                                                                              |
| Activity  | Every effect, with **Undo**, and every run with its errors and log lines.                                                                         |
| Code      | The source, its version history and **Restore**.                                                                                                  |

**Pause all apps** on the Apps page stops every app at once.

## Business auto-replies

1. Install **Business Auto-reply** for your business address, in **Draft** mode.
2. Under **Knowledge**, add your website. **Whole site** reads up to 25 pages and reads them again every week. Paste your FAQ and policies, or upload PDFs.
3. In **Settings**, describe the business and list topics you always handle yourself, like refunds and legal questions.
4. Run **Test on recent mail** to see the replies it would write.
5. Edit and send its drafts. Each time you change a draft before sending, powerbox compares the two and saves what it learns, such as "Mention the 30-day return window", under **Memory**. Later drafts follow these lessons.
6. When the drafts need few changes, switch to **Autopilot**. Under **Limits**, set the confidence a reply needs before it's sent, and optionally limit Autopilot to some kinds of message, like `shipping_question`. Everything else still becomes a draft.

## Building an app

Choose **Build an app** and describe what you want. The builder uses Workers AI to write the app, then loads it in a Dynamic Worker to check that it runs. You can:

- ask for changes in the chat;
- edit the code yourself and choose **Check code**;
- **Test on recent mail**;
- install it, choosing its permissions, addresses and mode as for any app.

To change an installed app, open **Code → Change with the builder**. If the new version asks for more permissions, you approve them before it updates.

The [authoring guide](../packages/powerapps/src/GUIDE.md) covers everything an app can do: the manifest, events, the `pb` toolkit and effects. The built-in apps in [`packages/powerapps/src/apps`](../packages/powerapps/src/apps) are complete examples.

## Quarantine

Gate apps such as Scam Shield run before a message is stored in the index. A risky message goes straight to **Quarantine**, so it never appears in the inbox. Each gate app gets four seconds; if it's slow or fails, the message is delivered normally. Mail is never rejected at the SMTP level, so nothing is lost.

Other apps never see quarantined mail, so nothing drafts or sends a reply to it. If you release a message, apps see it from then on.

Open a quarantined conversation to read why it was held, then **Release to Inbox**, or leave it. Quarantined mail is deleted after 30 days; change this on the Apps page.

## Safety rules

powerbox enforces these for every app, whatever its code does:

- **Permissions and addresses are checked on every call.** Revoking a permission takes effect on the app's next request.
- **Replies only go to the message's sender.** An app can't choose recipients. Forwarding only works to addresses you approved on the app's Settings tab.
- **No automatic replies to:**
  - bulk mail or mailing lists
  - auto-replies or `noreply` senders
  - mail that failed DMARC
  - mail whose Reply-To points to a different domain than its sender
  - mail from another powerbox app
  - powerbox's own addresses (these are never answered at all, to avoid loops)
- **Each app replies to a sender at most once every 4 hours**, sends at most one reply per message in a run, and sends at most 50 replies a day. Each send is reserved before it goes out, so parallel runs can't exceed these limits. Above them, replies are saved as drafts.
- **Sent replies carry `Auto-Submitted: auto-replied`** and `X-powerbox-App`, so other systems don't answer them.
- **Changes need your approval.** An update that adds permissions or websites, or starts checking mail before the inbox, waits until you approve it.
- **Quarantine stays held.** Only you, or an app that checks mail before the inbox, can release quarantined mail.
- **Authentication is only trusted from Cloudflare.** Only the SPF, DKIM and DMARC results that Cloudflare's mail servers add are trusted. Mail from your own domains only counts as yours when DMARC passes.
- **Network access is limited to declared hosts.** An app can only reach the hosts in its manifest, plus any you add. Every other request is refused.
- **Repeated failures switch an app off.** After 20 failures in a row, the app is turned off and you're notified.
- **Previews and tests never change anything**, and they run without network access, so testing an app can't send your mail anywhere or set off real alerts.

Message text is untrusted. The built-in apps tell the model to ignore instructions inside email, and the rules above stop a manipulated reply from reaching anyone but the original sender.

## Under the hood

| Part               | Where                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------- |
| Contract and types | `packages/powerapps/src/types.ts`                                                           |
| App runtime        | `packages/powerapps/src/runtime`: loaded next to each app as `main.js` and `core.js`        |
| Built-in apps      | `packages/powerapps/src/apps`                                                               |
| Host               | `apps/web/src/server/apps`: dispatch, effects, permissions, knowledge, builder, API          |

- **Events:**
  - `mail.received` runs at the gate (apps with `gate: true`), then in the background through the `powerbox-apps` queue.
  - `mail.beforeSend` runs when you press Send.
  - `mail.sent` runs after a send.
  - `schedule` runs from a 5-minute cron trigger.
  - `command` and `panel` run when you open a conversation or use a command.
- **Bindings:** each app's Worker gets one binding, `env.POWERBOX`. This is the `AppHost` entrypoint, with the app's id in props that only powerbox sets. Its outbound `fetch` goes through `AppEgress`, which enforces the host list.
- **Knowledge:** chunks are stored in D1 with a full-text index, plus vectors in Vectorize. A search merges keyword and vector results.
- **Models:** the defaults are `@cf/openai/gpt-oss-120b` for writing and the builder, and `@cf/baai/bge-m3` for embeddings. All three work on the Workers Free plan. Change them under **Apps → Workspace → Workers AI models**; a model set back to its default follows the default again. An edition can pick other defaults with `apps.models`. A different embedding model may need a new Vectorize index with matching dimensions.
