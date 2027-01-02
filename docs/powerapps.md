# Powerapps

Powerapps add features to powerbox. An app can:

- check mail before it reaches your inbox
- label and organize it
- answer customers from your website and documents
- keep the books: read invoices, PDFs included, into a ledger
- write you a short brief every morning
- remind you to follow up
- warn you before you send
- notify you on Telegram or Slack
- do anything else you can describe

powerbox comes with 17 apps. The builder writes new ones from a conversation.

Every app runs in its own sandboxed [Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/) on your Cloudflare account. An app never touches your mailbox directly. It returns **effects**, such as "label this", "move to Quarantine" or "draft this reply". powerbox checks each effect against the permissions you granted, then applies it, logs it, and keeps what it needs to undo it.

Powerapps are in preview and **off by default**. To turn them on, set the `APPS` variable to `on` (see [Configuration](configuration.md)). While they're off, no app runs and the Apps page is hidden. Installed apps and their data are kept, so they carry on when you turn apps back on.

## Turning Powerapps on and off

When the deployment allows apps, admins can turn Powerapps off or back on in one click from **Settings → General → Workspace → Powerapps** (and turn it off from **Apps → Workspace → Powerapps**). The setting applies across the workspace. Turning it off hides app surfaces, closes the builder and app endpoints, and disables app tools in MCP. Incoming mail still arrives. Jobs consumed while off are skipped. An operation already sent to an external service cannot be recalled. Expiration and retention cleanup continue.

Turning it back on restores the apps in their previous modes, including any pause. Use the past mail option on an app to cover a gap. The workspace switch cannot override a deployment or edition that disallows apps. App dashboards, app tools and builder access require unrestricted mailbox access because an app can aggregate several mailboxes.

## Requirements

- **`APPS` set to `on`**.
- The **Workers Paid plan**, for the Worker Loader that runs apps.
- **Workers AI**, for apps that write, classify or summarize, or [a model of your own](#using-another-model).
- A **Vectorize** index and a **queue**. Both are in `apps/web/wrangler.jsonc`; [Deployment](deployment.md#2-create-the-storage) shows how to create them.

powerbox deploys on either plan. On the Workers Free plan, Cloudflare refuses the Worker Loader binding, so `npm run deploy` deploys again without it: mail, search and everything else work as usual, apps are turned off, and the Apps page says why. Upgrade to Workers Paid and run `npm run deploy` again to turn apps on. Apps you installed before a downgrade are kept, and start again after the upgrade.

In local development (`npm run dev`), apps run in local Dynamic Workers. Workers AI always runs on Cloudflare, so apps that use it need the credentials in `apps/web/.env.cloudflare`. Vectorize isn't available locally, so knowledge search uses keywords only. To work on apps without a Cloudflare account, see [Developing apps](#developing-apps).

## Built-in apps

| App                 | What it does                                                                                                                                                                                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scam Shield         | Checks new mail before the inbox: failed SPF, DKIM and DMARC, look-alike domains, strangers using a colleague's name, changed bank details, mismatched links, requests for passwords. Quarantines what's risky, explains why, and remembers the senders you trust or block. |
| Smart Labels        | Sorts mail by labels you describe in your own words, and learns when you correct it.                                                                                                                                                                                        |
| Daily Brief         | Every morning, one message with what needs you, why, and by when.                                                                                                                                                                                                           |
| Business Auto-reply | Answers customer email from your website, documents and lessons. Writes drafts first; in Autopilot it checks its own facts, replies to what it can answer, and flags the rest. Lists the questions it couldn't answer, so you can teach it.                                 |
| Follow-up Reminders | Notices which mail you send expects an answer, and reminds you after a few working days with a follow-up already drafted.                                                                                                                                                   |
| Newsletter Digest   | Moves newsletters out of the inbox and posts one daily summary.                                                                                                                                                                                                             |
| VIP Alerts          | Stars mail from chosen senders and alerts you in powerbox, Telegram, Slack, Discord or a webhook.                                                                                                                                                                           |
| Sign-in Codes       | Shows one-time codes at the top of the message.                                                                                                                                                                                                                             |
| Receipts & Invoices | Reads vendor, amount, dates and number from a message or its PDF into a ledger you can export as CSV. Counts a purchase once, marks amounts to check, and reminds you before an invoice is due.                                                                             |
| Alias Guard         | For catch-all domains: warns when an address you gave one website starts getting mail from another.                                                                                                                                                                         |
| To-do               | A short list. Type something in, or add a message to come back to. On Home, or floating while you read.                                                                                                                                                                     |
| Writing Helper      | While you write: fixes spelling, makes a message shorter, warmer or more formal, translates it, writes a reply from your notes, suggests a subject.                                                                                                                         |
| Saved Replies       | Keeps answers you write again and again, and puts one in your message with a click. `{name}` becomes the other person’s first name, or is left out.                                                                                                                                         |
| Send Check          | Stops you before you send a message that forgot its attachment, still has a blank to fill in, or goes to a mistyped address.                                                                                                                                                |
| Deals               | A board for work you might win. Add a message, move it from stage to stage, and see what your open deals are worth and which have gone quiet. |
| Mail Rhythm         | Shows when your mail comes in, hour by hour over four weeks, and the quietest time to get something done. |
| People              | Shows who you're talking to beside each message: how long you've been in touch and your other conversations with them.                                                                                                                                                      |

## Installing an app

Open **Apps** in the sidebar (on a phone, in the bar at the bottom), then choose an app under **Add an app**. **Try it on my mail** shows what it would do with your latest 10 messages before you install anything. Then you decide four things:

- **Where to show it.** See [Where apps show](#where-apps-show).

- **Permissions.** Untick anything you don't want it to do. It can't do anything you didn't grant.
- **Addresses.** All addresses, whole domains or single addresses. The app only sees and changes mail for these.
- **Mode:**
  - **Off.** Doesn't run.
  - **Dry run.** Runs and logs what it would do; nothing changes. Start here.
  - **Draft.** Acts, but replies become drafts that you send.
  - **Autopilot.** Acts and replies on its own, within the safety rules below.

## Where apps show

An app can offer powerbox something to show, but it never puts itself anywhere you didn't agree to:

- **In the sidebar.** An app with a page of its own, like the receipts ledger, gets a place under **Your apps**. A number beside it says how many things need you, like invoices to pay.
- **Beside messages.** What the app knows about the message you're reading, with buttons to act on it. Warnings come first; apps with nothing to report are folded to one line. On a narrow window it's a strip of icons that opens over the message, and on a phone the same cards are under it. Hide an app from its **⋯** menu, and bring it back with **+**.
- **On Home.** Some apps have widgets: what needs you today, who owes you a reply, money due, spending per month, your to-do list. **Home** appears at the top of the sidebar once you put something on it; until then, find it with **⌘K**. **Arrange** lets you drag widgets into order, make them wider and take them away. powerbox still opens on your inbox.
- **In your message list.** Some apps put a short label on a message: an amount and when it’s due, a sign-in code, “Waiting for a reply”, “Draft ready”. An app has one label on a message, and takes it away when it no longer matters.
- **While you write.** Choose **Apps** next to Send for what your apps can do with the message: fix its spelling, insert a saved reply, remind you if nobody answers. Select a part first to change only that. When an app would replace what you wrote, you see the new text first, and you can undo it. Apps read a message you’re writing only when you use them there, or when you send it.
- **Floating.** Keep up to three widgets on screen while you read and write. Choose **Keep floating** on a widget, or in the **⋯** menu of an app beside a message. Drag one by its title, or focus the title and use the arrow keys; it snaps to the left or right edge. Fold it to its icon with **–**. An app from beside a message follows the message you open; drop it on the side panel to put it back. On a phone, each floating widget is a button that opens a sheet. Each browser remembers its own.

Most of what apps show is drawn by powerbox. An app can also draw something itself, like the board in Deals. That runs no scripts, loads nothing from the web and can't be seen outside its own box: a button in it can only run one of the app's own commands or open a message.

Everyone in a workspace arranges this for themselves. Change it on the app's page: **Add to sidebar** at the top, or **Where it shows** behind the settings button.

An app's own page shows what it keeps for you. How it's set up is behind the settings button at the top:

| Tab       | What it shows                                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview  | Where it shows, mode, usage, **Run on mail you already have**, **Test on recent mail**, and limits such as the confidence Autopilot needs and AI calls per day.     |
| Settings  | The app's own settings, its permissions, its addresses, extra websites it may contact, and approved forwarding addresses.                                           |
| Knowledge | Websites, pages, pasted text, PDF and Word files, and conversations the app can search.                                                                             |
| Memory    | Lessons the app follows, and how much data it keeps.                                                                                                                |
| Activity  | Every effect, with **Undo**; every run with its errors and log lines; and messages that are waiting to be tried again or couldn't be handled, with **Try all now**. |
| Code      | The source, its version history and **Restore**.                                                                                                                    |

**Pause all apps** suspends automatic processing while keeping app management available. Use the workspace switch above to turn off the entire program.

### Mail you already have

Apps act on mail that arrives after you install them. Apps that sort or record mail, such as Smart Labels, Receipts & Invoices and Alias Guard, can also go through older mail: choose how far back under **Run on mail you already have**. A run covers up to 2,000 messages, shows its progress, and can be stopped. It only labels, moves and records. It never replies, writes drafts or alerts you, and the app can't reach any website meanwhile.

### When a model is busy

A message isn't skipped because a model didn't answer. The app tries it again after 2 minutes, then after 10 and 30 minutes, 2 hours and 6 hours. If an app reaches its daily AI calls, the rest of its mail waits until the next day (UTC), and you get one notification. Neither counts as a failure of the app. Mail is always delivered on time, whatever its apps are doing.

## Business auto-replies

1. Install **Business Auto-reply** for your business address, in **Draft** mode.
2. Under **Knowledge**, add your website. **Whole site** reads up to 25 pages and reads them again every week. Paste your FAQ and policies, or upload PDFs.
3. In **Settings**, describe the business and list topics you always handle yourself, like refunds and legal questions.
4. Run **Test on recent mail** to see the replies it would write.
5. Edit and send its drafts. Each time you change a draft before sending, powerbox compares the two and saves what it learns, such as "Mention the 30-day return window", under **Memory**. Later drafts follow these lessons.
6. When the drafts need few changes, switch to **Autopilot**. Under **Limits**, set the confidence a reply needs before it's sent, and optionally limit Autopilot to some kinds of message, like `shipping_question`. Everything else still becomes a draft.

It only answers customers: people who buy from you or ask about what you sell. It leaves friends, suppliers and applicants alone. A draft that needs a fact you haven't given it has the gap in [brackets], and the question is listed on the app's page.

## Building an app

Choose **Build an app** and describe what you want. The builder uses the selected chat provider to write the app, then loads it in a Dynamic Worker, checks that it asks for the permissions it uses, and opens its page, widgets and simplest commands once. Whatever goes wrong is sent back to be fixed, and what's still wrong after that is in the reply. You can:

- ask for changes in the chat;
- edit the code yourself and choose **Check code**;
- **Test on recent mail**;
- install it, choosing its permissions, addresses and mode as for any app.

To change an installed app, open **Code → Change with the builder**. If the new version asks for more permissions, you approve them before it updates.

The [authoring guide](../packages/powerapps/src/GUIDE.md) covers everything an app can do: the manifest, events, the `pb` toolkit and effects. The built-in apps in [`packages/powerapps/src/apps`](../packages/powerapps/src/apps) are complete examples.

## Creating a draft through MCP

1. As a workspace admin, enable **Powerapps drafts** under **Settings → Developers**. This starts off disabled.
2. Connect an admin agent through the existing Powerbox MCP server. For an API key, use draft-only or send-guarded mode and explicitly grant **Propose Powerapps**. Read-only and mailbox-scoped keys cannot author apps. A signed-in admin connection follows the workspace toggle.
3. Have the agent call `powerapps_guide` and then `powerapps_create_draft` with a single `code` string containing a complete JavaScript module. The server inspects the manifest and handlers in a fresh Dynamic Worker with no host binding or network. It returns a build ID, review path, requested permissions, network hosts and gate status. The workspace accepts up to 20 outstanding MCP proposals.
4. Open the returned path or **Apps → In the builder**. Read the source and check the websites and address scope. MCP proposals start with permissions unchecked. Grant only what is needed before testing. Installation is a separate admin action. MCP tools cannot activate the draft or edit an installed app.

## Monitoring

Run `npm run eval:overview -w @powerbox/web` for a local benchmark. It times 25 warm overview requests against an in-memory database with 100,000 synthetic runs and 100,000 effects. It excludes authentication, network latency and model calls.

Open **Apps → Performance** as an admin. The overview covers today and the six previous UTC days. It shows recorded runs, failures, average handler duration and the current number of messages waiting to retry. Successful UI reads that skip run logging are excluded. Open an individual app’s **Activity** for per-run duration, effects and errors.

Chat statistics group calls by provider and purpose (apps, builder, draft feedback). They count logical calls, including failures, with retries included in elapsed time. Token counts depend on provider reporting. These figures exclude document conversion and embeddings. They are operational metrics and may differ from provider invoices. Daily aggregates contain no prompts or message text. Retention is 120 days for usage, 30 days for run history and 90 days for effects. The audit log records workspace changes, MCP actions and app configuration changes.

## Quarantine

Gate apps such as Scam Shield run before a message is stored in the index. A risky message goes straight to **Quarantine**, so it never appears in the inbox. Each gate app gets four seconds; if it's slow or fails, the message is delivered normally. Scam Shield gives its model 2.5 of those. When that isn't enough, or a stranger's message shows no warning signs, the model reads the message just after delivery, and can still move it to Quarantine and tell you. Mail is never rejected at the SMTP level, so nothing is lost.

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
- **Nothing is sent when it's no longer needed.** If someone answered the conversation, or the message went to Quarantine, while the app was working, the reply is dropped.
- **Replies can't bring in new links.** A reply that mentions a website or an email address that isn't in the app's settings, knowledge or the owner's own addresses is saved as a draft.
- **Sent replies carry `Auto-Submitted: auto-replied`** and `X-powerbox-App`, so other systems don't answer them.
- **Changes need your approval.** An update that adds permissions or websites, or starts checking mail before the inbox, waits until you approve it.
- **Quarantine stays held.** Only you, or an app that checks mail before the inbox, can release quarantined mail.
- **Authentication is only trusted from Cloudflare.** Only the SPF, DKIM and DMARC results that Cloudflare's mail servers add are trusted. Mail from your own domains only counts as yours when DMARC passes.
- **Network access is limited to declared hosts.** An app can only reach the hosts in its manifest, plus any you add. Every other request is refused.
- **Repeated failures switch an app off.** After 20 failures in a row, the app is turned off and you're notified.
- **Previews and tests** block direct network access and skip effects. A test that grants AI access can still send mail content to the selected chat provider and consume its quota.

Message text is untrusted. The built-in apps put it in prompts between random markers that a sender can't guess, and tell the model to ignore instructions between them. The rules above stop a manipulated reply from reaching anyone but the original sender.

## Under the hood

| Part               | Where                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| Contract and types | `packages/powerapps/src/types.ts`                                                    |
| App runtime        | `packages/powerapps/src/runtime`: loaded next to each app as `main.js` and `core.js` |
| Built-in apps      | `packages/powerapps/src/apps`                                                        |
| Host               | `apps/web/src/server/apps`: dispatch, effects, permissions, knowledge, builder, API  |

- **Events:**
  - `mail.received` runs at the gate (apps with `gate: true`), then in the background through the `powerbox-apps` queue.
  - `mail.beforeSend` runs when you press Send.
  - `mail.sent` runs after a send.
  - `mail.review` is a gate app's second look, after delivery.
  - `schedule` runs from a 5-minute cron trigger.
  - `command` and `panel` run when you open a conversation or use a command, and `home` when you open the app's page.
- **Labels in the list:** `message_chips` holds one for each app and message. “Draft ready” isn’t stored: it’s there while the draft is.
- **Views apps draw:** a card's `view` is HTML that `src/server/apps/view.ts` cleans with an allowlist. `src/ui/app-view.tsx` shows it in a frame without `allow-scripts`, under a policy that loads nothing, and listens for clicks on `data-command` and `data-message` from outside. App code only ever runs in its own Dynamic Worker.
- **Places:** `app_places` holds where each person shows an app, and `app_widgets` what's on their Home, in order. Floating widgets are remembered by the browser. Cards beside messages are kept for ten minutes in `app_panel_cache`, and dropped when the app stores something or runs a command.
- **Work:** `app_work` records each message an app has to handle, so a job the queue delivers twice runs once, and work that has to wait is found again by the cron trigger. `app_past` holds runs on older mail.
- **Bindings:** each app's Worker gets one binding, `env.POWERBOX`. This is the `AppHost` entrypoint, with the app's id in props that only powerbox sets. Its outbound `fetch` goes through `AppEgress`, which enforces the host list.
- **Knowledge:** chunks are stored in D1 with a full-text index, plus vectors in Vectorize. A search merges keyword and vector results.
- **Models:** the defaults are `@cf/openai/gpt-oss-120b` for reading and writing mail, `@cf/deepseek-ai/deepseek-v4.1-flash-1214` for the builder, and `@cf/baai/bge-m3` for embeddings. All of them run on Cloudflare. The builder's model needs the Workers Paid plan, like apps themselves, and takes [20 requests a minute](https://developers.cloudflare.com/workers-ai/platform/limits/), so it's a good builder but a poor choice for reading a busy inbox. Change them under **Apps → Workspace → Cloudflare model settings**; a model set back to its default follows the default again. An edition can pick other defaults with `apps.models`. A different embedding model may need a new Vectorize index with matching dimensions.

## Using another model

Choose **Apps → Workspace → AI for apps and the builder** and save. The selection covers app chat, draft feedback and the streaming builder. Only a server operator can configure destinations and credentials. Put API keys in Worker secrets. Keep model names and URLs in Worker variables. Set up the services you plan to use.

| Provider | Required configuration | Optional builder override |
| --- | --- | --- |
| [Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/configuration/bindings/) | `AI` binding | Change the code model under Cloudflare model settings |
| [OpenRouter](https://openrouter.ai/docs/api/reference/overview) | `OPENROUTER_API_KEY` secret and `OPENROUTER_MODEL` in provider/model form | `OPENROUTER_CODE_MODEL` |
| OpenAI-compatible | `LLM_URL` base URL, `LLM_MODEL` and `LLM_API_KEY` secret if required | `LLM_CODE_MODEL` |

An external builder model must support streaming chat completions. The compatible endpoint appends `/chat/completions` to the base URL. Use HTTPS, except for loopback development. URLs with credentials, query strings or fragments are refused. Redirects are blocked.

An unconfigured workspace keeps the existing `LLM_URL` route when set and otherwise uses Workers AI. OpenRouter requires explicit selection. If a configured service fails, requests stay with that service. **An external provider receives the prompts and mail content passed to it.** The Apps page displays its hostname.

Workers AI is still used, when it's bound, for two things: reading PDF and Office files, and knowledge search by meaning. Without it, apps can't read those files, and knowledge is searched by words. A small knowledge base, up to about eight passages, is always read in full.

## Developing apps

Two commands in `apps/web` run the built-in apps on a week of made-up mail (`evals/mail.ts`), without a Cloudflare account. Both need a chat model at `LLM_URL`. `npm run dev:llm` starts one on localhost that's answered by the [Claude Code](https://claude.com/claude-code) CLI you're signed in to; any other OpenAI-compatible service works too.

- `npm run eval:apps` runs every app in Autopilot, then compares what they did with what a person would expect: scams caught, good mail left alone, labels, amounts, and what replies say and don't say. `npm run eval:apps -- hard` uses a harder set. Add a message there when an app gets one wrong. Set `SHOW=1` to read the replies.
- `npm run preview:apps` opens the real powerbox on localhost with the same mail and apps. Run `npm run build` first.

`npm run dev:llm` is for development only. Don't point a deployed powerbox at it.
