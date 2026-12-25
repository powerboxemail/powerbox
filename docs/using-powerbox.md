# Using powerbox

## Inboxes and folders

The sidebar has two parts:

- **Inboxes:** the button beside Compose. Tick any mix of domains and addresses, or **All inboxes**.
- **Folders:** Inbox, Starred, Snoozed, Sent, Drafts, Scheduled, Outbox, Archive, and Quarantine & Trash, one page with a switch between the two.

Folders and inboxes combine. For example, tick **acme.test** and then choose **Archive** to see only archived mail for that domain. With **All inboxes** selected, each message shows the address it was sent to, at the end of its preview.

On phones the inboxes button sits above the message list. On larger screens the list shows which inboxes you ticked, and you can change them there too.

A dot next to a domain means one of its setup steps needs attention. Open the domain in **Settings** to fix it.

## Reading

- The list shows one row per conversation: the people in it (you're "me"), how many messages it has, and its newest message. A conversation is bold while any message in it is unread.
- Select a conversation to open it. On wide screens the reader opens beside the list. On phones it opens full screen, with a back button.
- Opening a conversation marks it read. Unread messages and the newest one open fully; older ones fold to a line, and selecting one unfolds it.
- The newest message opens when you open a conversation, with any you haven't read. If mail arrives while you're reading, what you had open stays open, and the new message opens too with a coloured bar beside it until you've seen it. If it's out of view, a button takes you to it.
- Select an attachment to look at it in powerbox: pictures, PDFs, text, code, spreadsheets saved as CSV, sound and video. The arrow keys step through a message's files. powerbox checks that a file is what its name says before showing it. PDFs are drawn as pictures and web pages are shown as text, so nothing in a file can run. Other kinds of file download.
- Each message lists its attachments and an **Original .eml** download. Downloads require your session and are served so the browser can't run them.
- A long conversation shows its first message and its newest five. A line between them says how many older messages there are; select it to load five more.

### Profile pictures

- **Yours:** select your picture under **Settings → General → Account**. It shows in the sidebar, and on messages you send from an address that has no picture of its own.
- **An address's:** open its domain in **Settings → Domains & accounts** and select the picture beside the address. Only admins can change these.
- **Other people's:** powerbox shows the photo they set on [Gravatar](https://gravatar.com), or else the logo their domain publishes for mail apps (BIMI). It looks only for senders whose mail has passed DMARC here, so nobody can borrow a picture by faking an address. Everyone else gets initials.

Email doesn't carry the sender's picture. The photo Gmail shows beside a sender comes from their Google Account, and Google doesn't share it with other mail apps. In the same way, pictures you set here show only inside your workspace.

## Organising mail

Right-click a conversation (or long-press it on a phone), or use its **⋯** button, for everything you can do with it. Hovering a row also shows quick buttons: archive, delete, and read or unread. In an open conversation, the toolbar acts on the whole conversation, and each message has its own **Reply** and **⋯** buttons, which also open with a right-click on its header.

Almost every action shows a notice with **Undo**.

- **Select several:** tick the box that appears over a row's picture (on a phone, tap the picture), press `X` on a row, or `*` then `A` for the whole page. Shift-click selects a range. A toolbar then acts on all of them.
- **Mark as read or unread.** A message's own menu marks just that message.
- **Star.** Starred conversations are also in **Starred**.
- **Archive** takes a conversation out of the inbox without deleting it. **Move to Inbox** brings it back.
- **Snooze** hides a conversation until later today, tomorrow, the weekend, next week, or a date and time you pick. It then comes back to the top of your inbox, unread. A reply brings it back sooner. **Snoozed** lists what's waiting, soonest first.
- **Mute** archives a conversation and keeps its new replies out of your inbox. They still arrive, unread, in Archive. `is:muted` finds muted conversations.
- **Label as** adds or removes a label, or makes a new one. Labels show as chips and work with `label:` in search.
- **Report spam** moves a conversation to **Quarantine** with a *spam* label. **Not spam**, or **Release to Inbox**, brings it back. Quarantine empties itself after the number of days set on the Apps page, counted from when mail went in.
- **Block** a sender from a message's or conversation's menu: just that address, or everyone at their domain. Their new mail goes straight to Trash, already read, and no app sees it. Blocking doesn't bounce the mail, so senders can't tell. You can also move what they've already sent to Trash. Unblock them from the same menu, or under **Settings → Blocked senders**, where you can also add an address or domain.
- **Delete** moves a conversation, your replies included, to **Trash**. In a conversation, **Delete this message** removes just one message. **Restore** puts each message back where it was. Trash deletes everything for good 30 days after it went in. **Delete forever** and **Empty Trash now** don't wait, and ask first. While you're showing only some inboxes, **Empty Trash now** deletes only their mail.
- **Print** opens the conversation on plain white pages and starts printing.
- **View source** shows a received message's raw headers and body in a new tab.

### HTML mail and privacy

powerbox shows HTML mail as the sender designed it. It never runs anything the mail contains, and it never reveals that you opened it.

- **Cleaned on the server.** Scripts, frames, forms, embedded objects, event handlers and dangerous links are removed before the message reaches your browser.
- **Sandboxed.** The message is shown in a sandboxed frame that can't run scripts, under its own content policy. Even something the cleaner missed couldn't run or load anything.
- **Remote images are hidden by default.** Senders use them to learn when and where you open mail. Select **Show images** for one message, or **Always from this sender**. To show them in all your mail, set **Settings → Mail → Show images** to **Always**; it applies to this device, and mail in Quarantine still asks first. Images always load through powerbox's image proxy, so the sender sees Cloudflare, never your IP address, browser or cookies.
- **Tracking pixels are always removed.** Tiny or hidden images are dropped even when you show images. The bar above the message says how many were blocked.
- **Links** open in a new tab and don't tell the site where you came from.
- Images embedded in the message itself (`cid:`) show normally.

## Writing

- **Compose** opens a new message in a window at the bottom right. You can keep several open, minimise them, or expand one to full size. If you're viewing a single address, a new message starts from that address.
- **Reply**, **Reply all** and **Forward** sit at the bottom of a conversation and on each message. Replying from a conversation writes inline, under the message you answer; the **pop out** button moves the draft to a window. Replying from the list opens a window.
- **Reply** quotes the original and always sends from the address that received the message. Replying to a message you sent goes to the people you sent it to.
- **Reply all** also copies everyone else on the message, except your own addresses.
- **Forward** brings along the original's attachments and inline images, as far as the message limits allow; if some don't fit, powerbox says which it left out. The forward stays in the same conversation in powerbox but starts a new one for the people you send it to.
- Replies carry the whole conversation's `References`, so they thread correctly in Gmail, Outlook and other mail apps.
- **To, Cc and Bcc** take several addresses, separated by commas, and suggest people you've written to or heard from as you type a name or address. Enter or Tab picks the highlighted one. A message can have up to 50 recipients in all.
- **Formatting:** bold, italic, underline, strikethrough, text colour, highlight, headings, quotes, lists, alignment and links. Ctrl+B, Ctrl+I, Ctrl+U and Ctrl+K work as usual. **Clear formatting** removes it. Tools that don't fit the window are under **⋯**. Pasting from Word, Google Docs or a web page keeps simple formatting and drops the rest.
- **Images and attachments:** insert images into the text, or attach files with the paperclip, by dragging them in or by pasting. A message can carry up to 18 MB of attachments, at most 32 files.
- **Signatures:** set one per address under **Settings → Signatures**. New messages and replies get it automatically, and changing the From address swaps it.
- **Send later:** choose the arrow beside **Send** to pick a time, up to a year ahead. The message waits in **Scheduled**, and goes out even with powerbox closed. Open it there to edit it, change the time, or send it now. If a send fails for a reason that may pass, powerbox tries again for up to 6 hours; otherwise the message stays in Scheduled, marked **Not sent**, with the reason.
- **Drafts save automatically** as you type. A new message you close without typing anything isn't kept. Close a window and the draft stays in **Drafts**. If you edit the same draft in two places, powerbox notices and lets you choose which version to keep, rather than losing either.
- Every message is cleaned again on the server before sending and goes out with a plain-text version alongside the HTML.
- The **From** list groups your addresses by domain and shows each one's sender name. If sending isn't set up for the chosen domain yet, a notice links to its setup page.

### Delivery states

| Folder | Meaning                                                                     |
| ------ | --------------------------------------------------------------------------- |
| Sent   | Cloudflare accepted the message                                             |
| Outbox | Submission wasn't confirmed; check Cloudflare activity before sending again |

A send is never submitted twice, even if you retry the same draft.

When Cloudflare refuses a message outright, for example a recipient that isn't verified on the Workers Free plan, powerbox says **Not sent** with the reason, and the draft stays open to fix and send again. For an Outbox message, check **Email Sending → Activity** in Cloudflare, then choose **It was sent** or **Move to Drafts**. Moving it to Drafts warns you that sending again might deliver it twice.

## Search

Press `/` to search. Results appear as you type and match the beginnings of words, so `inv` finds "invoice". Accents don't matter, so `cafe` finds "café". Matches are highlighted in the list and in the message you open, and changing or clearing the search leaves that message open. Search covers the current folder and inbox; add `in:all`, or select **Search all folders**, to search everywhere.

| Type                                                 | To find                                                 |
| ---------------------------------------------------- | ------------------------------------------------------- |
| `from:ana`                                           | Mail from Ana, by name or address                       |
| `to:billing@`                                        | Mail to an address                                      |
| `subject:invoice`                                    | Words in the subject                                    |
| `"exact words"`                                      | An exact phrase                                         |
| `-word`                                              | Mail without a word                                     |
| `has:attachment`                                     | Mail with files                                         |
| `is:unread`, `is:read`, `is:starred`, `is:unstarred`, `is:muted` | By state                                    |
| `label:receipt`, `-label:newsletter`                 | By a label you or an [app](powerapps.md) added          |
| `after:2026-01-31`, `before:2026-03-01`              | By date, in your time zone (`before` excludes that day) |
| `newer_than:7d`, `older_than:1y`                     | By age: `d`, `w`, `m` or `y`                            |
| `in:inbox`, `in:sent`, `in:archive`, `in:snoozed`, `in:quarantine`, `in:trash`, `in:all` | In another folder, or all of them except Trash |

Results are conversations, like the list. Combine operators freely, for example `from:acme has:attachment newer_than:30d`. Focusing the empty search box lists these, and selecting one adds it. Inside the box, Enter searches straight away, Esc clears it, and ↓ moves to the results.

## Quick actions

Press `⌘K` or `Ctrl+K`, or select **Quick actions** beside your picture in the sidebar, to search everything you can open: a new message, folders and settings. Type a few letters, then press Enter.

## Keyboard shortcuts

Press `?` anywhere to see every shortcut.

| Keys                                       | Action                                                           |
| ------------------------------------------ | ---------------------------------------------------------------- |
| `C`                                        | Compose                                                          |
| `⌘`/`Ctrl`+`K`                             | Quick actions (while writing: insert a link)                     |
| `/`                                        | Search                                                           |
| `J` / `K`                                  | Next / previous conversation (opens it when one is already open) |
| `O` or Enter                               | Open the selected conversation                                   |
| `U`                                        | Back to the list                                                 |
| `N` / `P`                                  | Older / newer page                                               |
| `X`                                        | Select the conversation under the cursor                         |
| `*` then `A` / `N`                         | Select every conversation on the page / none                     |
| `R` / `A` / `F`                            | Reply / Reply all / Forward                                      |
| `E`                                        | Archive, or move back to Inbox (in Trash: restore)               |
| `#`                                        | Move to Trash (in Trash: delete forever)                         |
| `S`                                        | Star or unstar                                                   |
| `Shift`+`I` / `Shift`+`U`                  | Mark as read / unread                                            |
| `B`                                        | Snooze                                                           |
| `M`                                        | Mute or unmute                                                   |
| `!`                                        | Report spam (in Quarantine: not spam)                            |
| `G` then `I`, `S`, `B`, `T`, `D`, `L`, `A`, `O`, `X`, `P` | Go to Inbox, Starred, Snoozed, Sent, Drafts, Scheduled, Archive, Outbox, Trash, Settings |
| `⌘`/`Ctrl`+Enter                           | Send the draft you're typing in                                  |
| `⌘`/`Ctrl`+`Shift`+Enter                   | Send that draft later                                            |
| Esc                                        | Save and close that draft                                        |
| `⌘`/`Ctrl`+`Shift`+`M`                     | Minimise or restore that draft                                   |

In the list, these act on the selected conversations, or on the one under the cursor. Shortcuts also work after you click inside a message. To change any shortcut, open **Settings → Keyboard shortcuts**, select it and press the new keys. Two-key sequences such as `G` `I` work too. Backspace removes a shortcut, and Esc cancels. You can also turn off all single-key shortcuts there, if you use speech input or tend to press keys by accident. Your choices are saved in this browser.

## Themes

Open **Settings → Appearance**:

- **Mode:** System, Light or Dark.
- **Theme:** Cobalt (default), Amethyst, Ocean, Forest, Ember, Rose or Graphite.

Each device remembers its own choice.

## Phone and tablet

On phones powerbox works like an app:

- A bottom tab bar holds Inbox, Sent, Drafts, Archive and Settings, with unread counts. Scheduled, Snoozed, and Quarantine & Trash are under Settings.
- Long-press a conversation for its menu, or tap its picture to start selecting.
- A floating button opens Compose.
- The reader and composer open full screen.

To install it, open your powerbox URL in Safari or Chrome and choose **Add to Home Screen**. It opens without browser chrome, straight to your inbox.

## New mail sound

powerbox plays its own chime when mail reaches your inbox while it's open in a tab. Only one tab plays it, and a run of mail makes one sound. Browsers allow sound after you've clicked or typed in the page once. Turn it off, or listen to it, under **Settings → General**.

## Audit log

Admins can see who did what under **Settings → Audit log**: sign-ins, team, domain and address changes, mail sent, exports, and every API and MCP call, with the time, device and IP address. Filter it by activity, person, result or date, search it, and export it as CSV. Entries can't be changed, and are kept for a year.

## Signing out

Use the sign-out button next to your email in the sidebar, or **Settings → Account → Sign out**.
