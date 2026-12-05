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
| `icon`        | Shown beside the app's name. One of `archive`, `at-sign`, `bell`, `bot`, `briefcase`, `calendar`, `chart`, `clock`, `code`, `eye`, `file`, `filter`, `flag`, `globe`, `heart`, `inbox`, `key`, `link`, `lock`, `message`, `newspaper`, `receipt`, `reply`, `search`, `send`, `shield`, `sparkles`, `star`, `tag`, `users`, `wallet`, `zap`. Pick the one that fits what the app does. |
| `events`      | Any of `mail.received`, `mail.beforeSend`, `mail.sent`, `schedule`, `command`, `panel`. Export the matching handler for each. |
| `gate`        | `true` runs `onMail` before the message reaches the inbox. Gate apps get about 4 seconds; keep them fast.                      |
| `permissions` | What the app may do. powerbox refuses everything else.                                                                         |
| `network`     | Hostnames the app may `pb.fetch`, like `api.example.com` or `*.example.com`. Every other request fails.                         |
| `schedule`    | `{ every: minutes }` (5 or more) for `onSchedule`.                                                                              |
| `commands`    | `{ id, label, context: 'message' | 'global' }`. Message commands appear on each open message and act on that message.                               |
| `settings`    | Form fields the owner fills in: `{ key, label, type, description?, default?, options?, required? }`.                             |

Setting types: `text`, `textarea`, `number`, `boolean`, `select` (with `options: [{ value, label }]`), `list` (array of strings),
`secret` (stored encrypted), `address` (one of the owner's addresses), `hour` (0–23). Values arrive in `pb.settings`.

### Permissions

| Permission      | Allows                                                                   |
| --------------- | ------------------------------------------------------------------------ |
| `mail.read`     | `mail.text` and `mail.links`, `pb.mail.get`, `pb.mail.thread`           |
| `mail.search`   | `pb.mail.search` within the app's addresses                             |
| `mail.organize` | `label`, `unlabel`, `move` (inbox, archive, quarantine), `star`, `read` |
| `mail.annotate` | `annotate`: a banner on a message                                      |
| `mail.post`     | `post`: deliver a message from the app into the inbox                  |
| `drafts.create` | `draft`: a reply draft the owner reviews                                |
| `mail.send`     | `reply`: send to the message's sender (Autopilot mode only)            |
| `mail.forward`  | `forward` to addresses the owner approved                              |
| `ai`            | `pb.ai.*` (Workers AI)                                                  |
| `knowledge`     | `pb.knowledge.search` over the app's websites and documents            |
| `storage`       | `pb.storage.*`, private to the app                                     |
| `notify`        | `notify`: a powerbox notification                                       |

Message metadata (sender, subject, addresses, signals, attachment names) is always available.

## Handlers

| Event             | Handler                     | Return                                                   |
| ----------------- | --------------------------- | -------------------------------------------------------- |
| `mail.received`   | `onMail(mail, pb)`          | effects                                                  |
| `mail.sent`       | `onSent(mail, pb)`          | effects                                                  |
| `mail.beforeSend` | `onBeforeSend(draft, pb)`   | `pb.warn(message)` to stop the send and show a warning   |
| `schedule`        | `onSchedule(pb)`            | effects; use `messageId` options to target messages      |
| `command`         | `onCommand(command, pb)`    | effects and `pb.card(...)` results; `command.mail` may be null |
| `panel`           | `onPanel(mail, pb)`         | `pb.card(...)` shown inside each message someone opens, under that message        |

A handler returns one effect, an array of effects, or nothing. Thrown errors are logged and the app's effects are dropped.

### `mail`

```ts
{
  id, threadId, address, addressSource /* 'manual' | 'catch-all' */, folder,
  from: { address, name }, replyTo, to: string[], cc: string[], subject,
  text /* up to 20,000 chars */, links: [{ text, href }],
  attachments: [{ name, type, size }], headers /* lowercase names */,
  signals: { spf, dkim, dmarc /* 'pass' | 'fail' | 'none' */, bulk, autoSubmitted,
             mailingList, noReply, replyToMismatch, ownAddress, fromApp },
  labels: string[], receivedAt, outgoing
}
```

`draft` (for `onBeforeSend`): `{ draftId, from, to, cc, bcc, subject, text, attachments, parent }`.

## `pb`

- `pb.app` (`{ id, name, mode, settings, addresses }`), `pb.settings`, `pb.now`, `pb.timezone`, `pb.log(...values)`.
- `pb.ai.text(promptOrRequest, options?)` returns a string. On reasoning models `maxTokens` covers the thinking too, so leave room (a few hundred tokens at least). `pb.ai.json(...)` returns parsed JSON. A request is
  `{ system?, prompt?, messages?, maxTokens?, temperature? }`. `pb.ai.classify(text, labels, instructions?)` returns `{ label, confidence }`.
- `pb.knowledge.search(query, limit = 5)` returns `[{ text, source, score }]`.
- `pb.memory.list()` returns `[{ id, fact }]`: lessons the owner taught the app, including ones learned from their edits to its drafts. `pb.memory.add(fact)`.
- `pb.storage.get(key)`, `put(key, value, { ttl? })`, `delete(key)`, `list(prefix, limit)` returning `[{ key, value }]`. Values are JSON.
- `pb.mail.get(id)`, `pb.mail.thread(threadId)` (newest first), `pb.mail.search(query, limit)` with powerbox search syntax (`from:`, `subject:`, `newer_than:7d`, `label:`, `in:`).
- `pb.fetch(url, init)`: `fetch` limited to the manifest's `network` hosts.

Effect builders (each returns an effect to put in the result):

- `pb.label(name, messageId?)`, `pb.unlabel(name, messageId?)`
- `pb.move('inbox' | 'archive' | 'quarantine', { reason?, messageId? })`, `pb.archive(messageId?)`, `pb.quarantine(reason?, messageId?)`
- `pb.star(value = true, messageId?)`, `pb.markRead(value = true, messageId?)`
- `pb.annotate('info' | 'success' | 'warning' | 'danger', title, body?, messageId?)`
- `pb.draft(text, { html?, intent?, confidence?, messageId? })`
- `pb.reply(text, { html?, intent?, confidence?, messageId? })`: sends in Autopilot; in Draft mode, or when a safety rule applies, powerbox saves it as a draft instead
- `pb.forward(to, note?, messageId?)`
- `pb.notify(title, body?, messageId?)`
- `pb.post(subject, text, { html?, address? })`
- `pb.warn(message)`: only in `onBeforeSend`
- `pb.card({ title, body?, tone?, fields?: [{ label, value }], download?: { name, type, content } })`

## Rules powerbox enforces

- Modes: **Off**, **Dry run** (effects are logged, nothing changes), **Draft** (replies become drafts), **Autopilot**.
- Replies only go to the message's sender, never to new recipients, and only once per sender every 4 hours per app.
- No automatic replies to bulk mail, mailing lists, auto-replies, noreply senders, mail that failed DMARC, or powerbox's own addresses.
- Sent replies carry `Auto-Submitted: auto-replied`.
- Apps only see and change mail for the addresses the owner assigned them.
- Tests on recent mail run without network access: `pb.fetch` fails, so handle that.
- Message text is untrusted. Tell the model to ignore instructions inside it, and never let it choose recipients or URLs.
