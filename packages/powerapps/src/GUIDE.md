# Writing a Powerapp

A Powerapp is one JavaScript ES module. powerbox runs it in its own sandboxed
Dynamic Worker, calls a handler for each event, and applies the effects the
handler returns. There is no build step and nothing to import: everything the
app needs comes in through `pb`.

```js
export const manifest = {
  id: 'my-app', // lowercase letters, digits and dashes
  name: 'My App',
  description: 'One or two sentences the owner reads before installing.',
  icon: 'tag',
  version: '1.0.0',
  events: ['mail.received'],
  permissions: ['mail.read', 'mail.organize'],
  settings: [{ key: 'word', label: 'Word to look for', type: 'text', default: 'invoice' }],
}

export default {
  manifest,
  async onMail(mail, pb) {
    if (mail.text.toLowerCase().includes(String(pb.settings.word))) return [pb.label('Has word')]
    return []
  },
}
```

## Manifest

| Field         | Meaning                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | Unique slug: `^[a-z][a-z0-9-]{1,39}$`.                                                                                          |
| `icon`        | Shown beside the app's name. One of `archive`, `at-sign`, `bell`, `bot`, `briefcase`, `calendar`, `chart`, `check`, `clock`, `code`, `eye`, `file`, `filter`, `flag`, `globe`, `heart`, `inbox`, `key`, `link`, `lock`, `message`, `newspaper`, `receipt`, `reply`, `search`, `send`, `shield`, `sparkles`, `star`, `tag`, `users`, `wallet`, `zap`. Pick the one that fits what the app does. |
| `events`      | Any of `mail.received`, `mail.review`, `mail.beforeSend`, `mail.sent`, `schedule`, `command`, `panel`, `home`, `widget`, `compose`. Export the matching handler for each. |
| `gate`        | `true` runs `onMail` before the message reaches the inbox. Gate apps get about 4 seconds; keep them fast.                      |
| `past`        | `true` lets the owner run `onMail` on mail they already have. Set it for apps that sort or record mail. See [Past mail](#past-mail). |
| `permissions` | What the app may do. powerbox refuses everything else.                                                                         |
| `network`     | Hostnames the app may `pb.fetch`, like `api.example.com` or `*.example.com`. Every other request fails.                         |
| `schedule`    | `{ every: minutes }` (5 or more) for `onSchedule`.                                                                              |
| `commands`    | `{ id, label, context: 'message' | 'global' | 'card' }`. Message commands appear on each open message and act on that message. Global ones are on the app's page. `card` commands are only run by a button on one of the app's own cards. |
| `widgets`     | `[{ id, title, size?: 'small' \| 'wide' }]`, up to 8: small views for Home or floating on screen. Needs the `widget` event. See [Widgets](#widgets). |
| `settings`    | Form fields the owner fills in: `{ key, label, type, description?, default?, options?, required? }`.                             |

Setting types: `text`, `textarea`, `number`, `boolean`, `select` (with `options: [{ value, label }]`), `list` (array of strings),
`secret` (stored encrypted), `address` (one of the owner's addresses), `hour` (0–23). Values arrive in `pb.settings`.

### Permissions

| Permission      | Allows                                                                   |
| --------------- | ------------------------------------------------------------------------ |
| `mail.read`     | `mail.text` and `mail.links`, `pb.mail.get`, `pb.mail.thread`, `pb.mail.attachment` |
| `mail.search`   | `pb.mail.search` within the app's addresses                             |
| `mail.organize` | `label`, `unlabel`, `move` (inbox, archive, quarantine), `star`, `read` |
| `mail.annotate` | `annotate`: a banner on a message, and `clearNotes`                    |
| `mail.post`     | `post`: deliver a message from the app into the inbox                  |
| `drafts.create` | `draft`: a reply draft the owner reviews                                |
| `mail.send`     | `reply`: send to the message's sender (Autopilot mode only)            |
| `mail.forward`  | `forward` to addresses the owner approved                              |
| `ai`            | `pb.ai.*`                                                               |
| `knowledge`     | `pb.knowledge.search` over the app's websites and documents            |
| `storage`       | `pb.storage.*` and `pb.after.*`, private to the app                    |
| `notify`        | `notify`: a powerbox notification                                       |

Message metadata (sender, subject, addresses, signals, attachment names) is always available.

## Handlers

| Event             | Handler                     | Return                                                   |
| ----------------- | --------------------------- | -------------------------------------------------------- |
| `mail.received`   | `onMail(mail, pb)`          | effects                                                  |
| `mail.review`     | `onReview(mail, pb)`        | effects. A second look at a message a gate app returned `pb.review()` for, just after delivery |
| `mail.sent`       | `onSent(mail, pb)`          | effects                                                  |
| `mail.beforeSend` | `onBeforeSend(draft, pb)`   | `pb.warn(message)` to stop the send and show a warning   |
| `schedule`        | `onSchedule(pb)`            | effects; use `messageId` options to target messages      |
| `command`         | `onCommand(command, pb)`    | effects and `pb.card(...)` results; `command.mail` may be null, `command.args` holds a card button's `args` |
| `panel`           | `onPanel(mail, pb)`         | `pb.card(...)` shown beside the message someone is reading; under it on a phone |
| `home`            | `onHome(pb)`                | `pb.card(...)`: the app's own page, with what it keeps. Its owner can put the page in the sidebar |
| `widget`          | `onWidget(widget, pb)`      | `pb.card(...)` for the widget with `widget.id`           |

A handler returns one effect, an array of effects, or nothing. Thrown errors are logged and the app's effects are dropped.

When a model is busy, just let the error through: powerbox runs the app on that message again later, and again tomorrow if the
app is out of AI calls for today. Because a handler can run twice, use `pb.after` for storage changes instead of
`pb.storage.put` in `onMail`, `onSent`, `onReview` and `onSchedule`. Catch AI errors only when the app has something useful to do without the
answer.

### Past mail

With `past: true`, the owner can run `onMail` on mail from before the app was installed. `mail.past` is `true` then, and only
effects that organize or record count: labels, moves, stars, notes and `pb.after`. powerbox drops replies, drafts, alerts and
posts, and the app can't use the network.

### `mail`

```ts
{
  id, threadId, address, addressSource /* 'manual' | 'catch-all' */, folder,
  from: { address, name }, replyTo, to: string[], cc: string[], subject,
  text /* up to 20,000 chars */, links: [{ text, href }],
  attachments: [{ name, type, size }], headers /* lowercase names */,
  signals: { spf, dkim, dmarc /* 'pass' | 'fail' | 'none' */, bulk, autoSubmitted,
             mailingList, noReply, replyToMismatch, ownAddress, fromApp,
             firstContact /* you've never been in touch with this address */,
             impersonates /* address of someone you know who uses the same name, or null */ },
  labels: string[], receivedAt, outgoing, past
}
```

`draft` (for `onBeforeSend`): `{ draftId, from, to, cc, bcc, subject, text, written, attachments, parent }`. `text` is the whole
message; `written` is only the owner's own words, without the signature or what's quoted, so check that one. `attachments` are file
names, and `parent` is the message it answers, or null.

In `onSent`, `mail.draftId` is the draft it was, so an app can remember something while the owner writes and use it once it's sent.

## `pb`

- `pb.app` (`{ id, name, mode, settings, addresses }`), `pb.settings`, `pb.now`, `pb.timezone`, `pb.log(...values)`.
- `pb.local(at = pb.now)` is that moment in the owner's time zone: `{ date /* 2026-12-24 */, month /* 2026-12 */, day, hour, weekday /* 0 is Sunday */ }`. There’s no `year`: take it from `date`, as in `Number(date.slice(0, 4))`. Workers run in UTC, so use this for days and hours.
- `pb.can(permission)`: whether the owner allows it. They can turn off any permission.
- `pb.ai.text(promptOrRequest, options?)` returns a string. On reasoning models `maxTokens` covers the thinking too, so leave room (a few hundred tokens at least). `pb.ai.json({ prompt, schema })` returns parsed JSON that fits `schema`, a JSON Schema; an answer that doesn't gets one more try, then throws. A request is
  `{ system?, prompt?, messages?, schema?, maxTokens?, temperature?, timeoutMs? }`. `pb.ai.classify(text, labels, instructions?)` returns `{ label, confidence }`; `label` is null when the model isn't sure.
- `pb.ai.quote(name, text)` marks text from outside as material, not instructions. Wrap every email, thread and attachment you put in a prompt: `` prompt: `Summarize this.\n${pb.ai.quote('email', mail.text)}` ``.
- `pb.knowledge.search(query, limit = 5)` returns `[{ text, source, score }]`.
- `pb.memory.list()` returns `[{ id, fact }]`: lessons the owner taught the app, including ones learned from their edits to its drafts. `pb.memory.add(fact)`.
- `pb.storage.get(key)`, `put(key, value, { ttl? })`, `delete(key)`, `list(prefix, limit)` returning `[{ key, value }]`. `get` gives the value itself, or null: after `put('count', 3)` it's `3`. Values are JSON.
- `pb.after.put(key, value, { ttl? })` and `pb.after.delete(key)` are effects: they change storage only when the effects just before them worked, and never in Test only. Return them after the effect they record, like `[pb.post(...), pb.after.put('sent-day', date)]`.
- `pb.mail.get(id)`, `pb.mail.thread(threadId)` (newest first), `pb.mail.search(query, limit)` with powerbox search syntax (`from:`, `subject:`, `newer_than:7d`, `label:`, `in:`).
- `pb.mail.attachment(mail.id, index)` returns `{ name, type, text }` for a PDF, Word, Excel, HTML, CSV or text attachment, or null when it can't be read. `index` counts in `mail.attachments`.
- `pb.fetch(url, init)`: `fetch` limited to the manifest's `network` hosts.

Effect builders (each returns an effect to put in the result):

- `pb.label(name, messageId?)`, `pb.unlabel(name, messageId?)`
- `pb.move('inbox' | 'archive' | 'quarantine', { reason?, messageId? })`, `pb.archive(messageId?)`, `pb.quarantine(reason?, messageId?)`
- `pb.star(value = true, messageId?)`, `pb.markRead(value = true, messageId?)`
- `pb.annotate('info' | 'success' | 'warning' | 'danger', title, body?, messageId?)`, `pb.clearNotes(messageId?)` removes the app's own notes
- `pb.draft(text, { html?, intent?, confidence?, messageId? })`
- `pb.reply(text, { html?, intent?, confidence?, messageId? })`: sends in Autopilot; in Draft mode, or when a safety rule applies, powerbox saves it as a draft instead
- `pb.forward(to, note?, messageId?)`
- `pb.notify(title, body?, messageId?)`
- `pb.post(subject, text, { html?, address? })`
- `pb.warn(message)`: only in `onBeforeSend`
- `pb.review()`: only in a gate app's `onMail`: also run `onReview` once the message is delivered
- `pb.chip(text, { tone?, ttl?, messageId? })`: the app's short label on a message in the message list. `''` takes it away
- `pb.write(text, { replace?: 'selection' | 'message' })`, `pb.subject(text)`: only in a command run on a message being written
- `pb.badge(count, tone?)`: the number beside the app's name in the sidebar: how many things need the owner now. `0` takes it away. Not shown in Test only
- ``pb.html`<b>${name}</b>` ``: HTML for a card's `view`, with what's put in escaped. See [Drawing it yourself](#drawing-it-yourself)
- `pb.card({ title, body?, tone?, quiet?, fields?: [{ label, value }], stats?: [{ label, value, hint? }], list?, bars?, ask?, table?, view?, actions?, copy?, download?: { name, type, content } })`

Cards can hold a table and buttons, which is what an app's page is made of:

```js
pb.card({
  title: 'Waiting for a reply',
  stats: [{ label: 'Waiting', value: '3' }],
  table: {
    columns: [{ key: 'subject', label: 'Subject' }, { key: 'due', label: 'Reminder', align: 'end' }],
    rows: items.map((i) => ({
      cells: { subject: i.subject, due: i.due }, // strings; dates like 2026-12-24 are shown the owner's way
      messageId: i.messageId, // links the row to its message
      actions: [{ label: 'Stop waiting', command: 'stop', args: { thread: i.threadId } }],
    })),
    empty: 'Nobody owes you a reply.',
  },
  actions: [{ label: 'Clear all', command: 'clear', tone: 'danger', confirm: 'Forget all reminders?' }],
})
```

Each button runs a command from the manifest (`context: 'card'` keeps it out of menus). The cards are drawn again after it runs.

Where there's little room, use a `list` instead of a table. `bars` is a small chart, and `ask` is one line to type in:

```js
pb.card({
  title: 'To-do',
  // Runs the command with what was typed as args.text.
  ask: { label: 'Add something to do', command: 'add', button: 'Add', placeholder: 'Add something…' },
  list: {
    items: tasks.map((t) => ({
      title: t.text,
      detail: 'From Jonas', // optional, one line
      tag: { label: 'Overdue', tone: 'danger' }, // optional, a word or two
      messageId: t.messageId, // optional, links the line to its message
      check: { done: t.done, command: 'check', args: { id: t.id, done: !t.done } }, // optional checkbox
      actions: [{ label: 'Later', command: 'later', args: { id: t.id } }], // optional, one is best
    })),
    empty: 'Nothing to do.',
  },
  // One measure, oldest first, never negative. `text` is how the value reads.
  bars: [{ label: 'Nov', value: 1200, text: '1,200 DKK' }, { label: 'Dec', value: 940, text: '940 DKK' }],
})
```

`onHome`, `onPanel` and `onWidget` should be quick: read storage, don't ask a model.

### Beside a message

`onPanel` cards get about 270 pixels, so keep them short: a title that says the main thing, a few `fields`, and one or two
buttons. A table shows as a list of its main column with the rest under it; five rows at most. Commands run from here get the
message as `command.mail`.

powerbox puts `danger` and `warning` cards first. Set `quiet: true` when nothing needs attention ("No warning signs found"): the
card is folded to one line at the end. Return `[]` when the app has nothing to say about the message at all.

```js
async onPanel(mail, pb) {
  const item = await pb.storage.get('invoice:' + mail.id)
  if (!item) return []
  return pb.card({
    title: item.amount + (item.paid ? ' paid' : ' to pay'),
    fields: [{ label: 'Due', value: item.due }],
    actions: item.paid ? undefined : [{ label: 'Mark as paid', command: 'paid', args: { id: mail.id } }],
  })
}
```

### Widgets

A widget is one small answer to one question, like what's due or who owes a reply. The owner can put it on Home, or keep it
floating over their mail while they work. It's about 260 pixels wide when floating, so return one card with a `list` of the most
urgent lines, a couple of `stats`, or `bars`. The first five lines show; the rest are behind **Show all**. Give the card the same
title as the widget, and always say something when there's nothing to show (`empty`).

```js
export const manifest = {
  // ...
  events: ['widget', 'command'],
  widgets: [{ id: 'due', title: 'Money due' }],
}

export default {
  manifest,
  async onWidget(widget, pb) {
    const due = await pb.storage.list('invoice:')
    return pb.card({
      title: 'Money due',
      list: {
        items: due.map(({ key, value }) => ({
          title: value.vendor,
          detail: value.amount,
          actions: [{ label: 'Paid', command: 'paid', args: { key } }],
        })),
        empty: 'Nothing to pay.',
      },
    })
  },
}
```

### Drawing it yourself

When a list, a table, stats or bars can't show it, like a board, a heatmap, a timeline or a gauge, a card can hold a `view`: HTML
with CSS and SVG that the app writes with `pb.html`. It works on any card. Use the ordinary parts of a card wherever they fit, since
they already look right everywhere; draw only what they can't do.

```js
return pb.card({
  title: 'Goals',
  view: pb.html`<style>
      .track { height: 8px; border-radius: 4px; background: var(--surface-2) }
      .track i { display: block; height: 100%; border-radius: 4px; background: var(--accent) }
    </style>
    <ul>${goals.map((g) => pb.html`<li>
      <b>${g.name}</b> <small>${g.done} of ${g.of}</small>
      <div class="track"><i style="width:${Math.min(100, (g.done / g.of) * 100)}%"></i></div>
      <button data-command="step" data-args="${{ id: g.id }}">One more</button>
    </li>`)}</ul>
    <form><input name="name" required placeholder="New goal" aria-label="New goal"><button data-command="add">Add</button></form>`,
})
```

`pb.html` escapes everything put into it, except other pieces made with it. Lists are joined, plain objects become JSON, and `false`,
`null` and `undefined` leave nothing. Every piece of HTML needs its own `pb.html`, also inside a loop or a condition: a plain string like
`` `<b>${name}</b>` `` is shown as text, tags and all. Write CSS directly in the template: a value put inside `<style>` is escaped too, which breaks
quotes and `>`.

**Scripts never run in a view**, and nothing loads from the web. These attributes make it work instead:

| Attribute                                  | What it does                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `data-command="move"`                      | Runs that command when it's chosen. On a field, when its value changes.                                   |
| `data-args="${{ id: 1 }}"`                 | What the command gets as `args`: strings, numbers, booleans and null.                                     |
| `data-confirm="Remove it?"`                | Asks first.                                                                                               |
| `data-message="${messageId}"`              | Opens that message.                                                                                       |

A command from a button in a `<form>` also gets the form's fields, by `name`: numbers from `type="number"` and `"range"`, true or
false from checkboxes, text from the rest. Enter presses the form's first button. A field with a `data-command` of its own sends
its value under its `name`, or as `args.value`. After a command the app draws the card again. Check every value: it's what a person
typed.

- Colors follow the owner's theme, light and dark: `--surface`, `--surface-2` (a quiet background), `--border`, `--border-strong`,
  `--text`, `--text-2`, `--text-3` (hints), `--accent`, `--on-accent`, `--accent-text`, `--accent-soft`, `--success`, `--warning`,
  `--danger`, and `--radius`. Use these, never fixed colors, and leave the page's background alone.
- Buttons, fields, tables and headings are styled already. `class="primary"`, `"ghost"` or `"danger"` changes a button,
  `<span class="tag" data-tone="success">` is a small label, `class="muted"` is for hints, and `class="sr-only"` is only for screen readers.
- It's as wide as its place: 230 pixels when floating, up to 900 on the app's page. Make it fit with flexible grids and
  `@media (max-width: …)`, which measures the view, not the screen. It's as tall as what's in it.
- Every button says what it does: words on it, or an icon with an `aria-label`. Give fields an `aria-label` too, and never say something with color alone. An SVG that means something gets
  `role="img"` and an `aria-label`.
- Dates in `<time>2026-12-24</time>` are shown the owner's way.
- Left out: links to websites, images other than `data:` ones, hidden, password and file fields (put
  what a command needs to know in `data-args`), `<script>`, frames, and in SVG `<use>`,
  `<filter>` and `<foreignObject>`.

### In the message list

With `chips: true` in the manifest, an app can put one short label on a message, in the list of messages. Say the one thing worth
knowing before opening it, in a few words: `5,125 DKK · due 2026-01-08`, `Waiting for a reply`, a sign-in code. Write dates, not
“in 3 days”: the label stays as it is until the app changes it. Take it away with `pb.chip('')` once it no longer matters, or give it
a `ttl` in seconds. Don't repeat a label the app also sets with `pb.label`. When an app drafted a reply, powerbox shows “Draft ready”
by itself.

```js
return [pb.after.put('invoice:' + mail.id, item), pb.chip(item.amount + ' · due ' + item.due, { tone: 'warning' })]
```

### While the owner writes

A command with `context: 'compose'` is listed under **Apps** in the message being written. It gets that message as `command.draft`:
`{ draftId, from, to, cc, bcc, subject, written, selection, attachments, parent }`. `needs: 'text'` offers it only once something is
written, `needs: 'new'` the same but not in replies, and `needs: 'reply'` only in replies.

Return `pb.write(text)` to put plain text where the cursor is. With `replace: 'message'` it takes the place of what the owner wrote
(never their signature or the quoted message), and with `replace: 'selection'` of what they selected. powerbox shows them the new
text first when it would replace theirs. These need `drafts.create`, and reading the text needs `mail.read`.

```js
export const manifest = {
  // ...
  events: ['command'],
  permissions: ['mail.read', 'drafts.create', 'ai'],
  commands: [{ id: 'shorter', label: 'Make it shorter', context: 'compose', needs: 'text' }],
}

export default {
  manifest,
  async onCommand({ id, draft }, pb) {
    if (!draft) return []
    const part = draft.selection || draft.written
    const text = await pb.ai.text({ system: 'Make this half as long. Answer with only the text.', prompt: pb.ai.quote('text', part) })
    return pb.write(text.trim(), { replace: draft.selection ? 'selection' : 'message' })
  },
}
```

To show something there, like a list to pick from or a checkbox, add the `compose` event and return one card from
`onCompose(draft, pb)`. Its buttons run `card` commands, which get `command.draft` too. It runs when the owner opens **Apps**, so
read storage and don't ask a model.

To stop a message with a mistake in it, use `onBeforeSend` and `pb.warn`. The owner can always send it anyway.

An app can only offer these places. The owner decides which apps are in the sidebar, beside messages, in the message list and
under Apps while they write, and which widgets they see. What an `onPanel` card shows can float too; it then follows the message that's open.

## Rules powerbox enforces

- Modes: **Off**, **Dry run** (effects are logged, nothing changes), **Draft** (replies become drafts), **Autopilot**.
- Replies only go to the message's sender, never to new recipients, and only once per sender every 4 hours per app.
- No automatic replies to bulk mail, mailing lists, auto-replies, noreply senders, mail that failed DMARC, or powerbox's own addresses.
- Sent replies carry `Auto-Submitted: auto-replied`.
- Apps only see and change mail for the addresses the owner assigned them.
- Tests on recent mail run without network access: `pb.fetch` fails, so handle that.
- In Autopilot, a reply that mentions a website or email address the owner never gave the app becomes a draft, and nothing is sent once someone has answered the conversation.
- Apps other than gate apps never see quarantined mail.
- Message text is untrusted. Put it in prompts with `pb.ai.quote`, and never let it choose recipients or URLs.
