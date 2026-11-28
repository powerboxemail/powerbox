# Using Powerbox

## Inboxes and folders

The sidebar has two parts:

- **Folders:** Inbox, Starred, Sent, Drafts, Outbox and Archive.
- **Inboxes:** All inboxes, each connected domain, and the addresses under each domain.

Folders and inboxes combine. For example, choose **acme.test** and then **Archive** to see only archived mail for that domain. With **All inboxes** selected, each message shows a small tag with the address it was sent to.

On tablets and phones the inbox list moves into a switcher button above the message list.

A dot next to a domain means one of its setup steps needs attention. Open the domain in **Settings** to fix it.

## Reading

- Select a conversation to open it. On wide screens the reader opens beside the list. On phones it opens full screen, with a back button.
- Opening a conversation marks it read.
- **Archive** moves the conversation out of the inbox, and the notice that follows offers **Undo**. The **Star** button adds it to Starred.
- Each message lists its attachments and an **Original .eml** download. Downloads require your session and are served so the browser can't run them.
- Long conversations load five messages at a time. Select **Show older messages** to load more.

### HTML mail and privacy

Powerbox shows HTML mail as the sender designed it. It never runs anything the mail contains, and it never reveals that you opened it.

- **Cleaned on the server.** Scripts, frames, forms, embedded objects, event handlers and dangerous links are removed before the message reaches your browser.
- **Sandboxed.** The message is shown in a sandboxed frame that can't run scripts, under its own content policy. Even something the cleaner missed couldn't run or load anything.
- **Remote images are hidden by default.** Senders use them to learn when and where you open mail. Select **Show images** for one message, or **Always from this sender**. Images always load through Powerbox's image proxy, so the sender sees Cloudflare, never your IP address, browser or cookies.
- **Tracking pixels are always removed.** Tiny or hidden images are dropped even when you show images. The bar above the message says how many were blocked.
- **Links** open in a new tab and don't tell the site where you came from.
- Images embedded in the message itself (`cid:`) show normally.

## Writing

- **Compose** opens a new message in a window at the bottom right. You can keep several open, minimise them, or expand one to full size. If you're viewing a single address, a new message starts from that address.
- **Reply** quotes the original and always sends from the address that received the message.
- **To, Cc and Bcc** take several addresses, separated by commas. A message can have up to 50 recipients in all.
- **Formatting:** bold, italic, underline, strikethrough, text colour, highlight, headings, quotes, lists, alignment and links. Ctrl+B, Ctrl+I, Ctrl+U and Ctrl+K work as usual. **Clear formatting** removes it. Pasting from Word, Google Docs or a web page keeps simple formatting and drops the rest.
- **Images and attachments:** insert images into the text, or attach files with the paperclip, by dragging them in or by pasting. A message can carry up to 18 MB of attachments, at most 32 files.
- **Signatures:** set one per address under **Settings → Signatures**. New messages and replies get it automatically, and changing the From address swaps it.
- **Drafts save automatically** as you type. Close a window and the draft stays in **Drafts**. If you edit the same draft in two places, Powerbox notices and lets you choose which version to keep, rather than losing either.
- Every message is cleaned again on the server before sending and goes out with a plain-text version alongside the HTML.
- The **From** list groups your addresses by domain and shows each one's sender name. If sending isn't set up for the chosen domain yet, a notice links to its setup page.

### Delivery states

| Folder | Meaning                                                                     |
| ------ | --------------------------------------------------------------------------- |
| Sent   | Cloudflare accepted the message                                             |
| Outbox | Submission wasn't confirmed; check Cloudflare activity before sending again |

A send is never submitted twice, even if you retry the same draft.

When Cloudflare refuses a message outright, for example a recipient that isn't verified on the Workers Free plan, Powerbox says **Not sent** with the reason, and the draft stays open to fix and send again. For an Outbox message, check **Email Sending → Activity** in Cloudflare, then choose **It was sent** or **Move to Drafts**. Moving it to Drafts warns you that sending again might deliver it twice.

## Search

Press `/` to search. Results appear as you type and match the beginnings of words, so `inv` finds "invoice". Accents don't matter, so `cafe` finds "café". Matches are highlighted in the list. Search covers the current folder and inbox; add `in:all`, or select **Search all folders**, to search everywhere.

| Type                                                 | To find                                                 |
| ---------------------------------------------------- | ------------------------------------------------------- |
| `from:ana`                                           | Mail from Ana, by name or address                       |
| `to:billing@`                                        | Mail to an address                                      |
| `subject:invoice`                                    | Words in the subject                                    |
| `"exact words"`                                      | An exact phrase                                         |
| `-word`                                              | Mail without a word                                     |
| `has:attachment`                                     | Mail with files                                         |
| `is:unread`, `is:read`, `is:starred`, `is:unstarred` | By state                                                |
| `label:receipt`, `-label:newsletter`                 | By a label you or an [app](powerapps.md) added          |
| `after:2026-01-31`, `before:2026-03-01`              | By date, in your time zone (`before` excludes that day) |
| `newer_than:7d`, `older_than:1y`                     | By age: `d`, `w`, `m` or `y`                            |
| `in:inbox`, `in:sent`, `in:archive`, `in:quarantine`, `in:all` | In another folder, or all of them             |

Combine them freely, for example `from:acme has:attachment newer_than:30d`. Focusing the empty search box lists these, and selecting one adds it. Inside the box, Enter searches straight away, Esc clears it, and ↓ moves to the results.

## Keyboard shortcuts

Press `?` anywhere to see every shortcut.

| Keys                                       | Action                                                           |
| ------------------------------------------ | ---------------------------------------------------------------- |
| `C`                                        | Compose                                                          |
| `/`                                        | Search                                                           |
| `J` / `K`                                  | Next / previous conversation (opens it when one is already open) |
| `O` or Enter                               | Open the selected conversation                                   |
| `U`                                        | Back to the list                                                 |
| `N` / `P`                                  | Older / newer page                                               |
| `R`                                        | Reply                                                            |
| `E`                                        | Archive, or move back to Inbox                                   |
| `S`                                        | Star or unstar                                                   |
| `Shift`+`U`                                | Mark as unread                                                   |
| `G` then `I`, `S`, `T`, `D`, `A`, `O`, `P` | Go to Inbox, Starred, Sent, Drafts, Archive, Outbox, Settings    |
| `⌘`/`Ctrl`+Enter                           | Send the draft you're typing in                                  |
| Esc                                        | Save and close that draft                                        |
| `⌘`/`Ctrl`+`Shift`+`M`                     | Minimise or restore that draft                                   |
| `⌘`/`Ctrl`+`K`                             | Insert a link while writing                                      |

Shortcuts also work after you click inside a message. To change any shortcut, open **Settings → Keyboard shortcuts**, select it and press the new keys. Two-key sequences such as `G` `I` work too. Backspace removes a shortcut, and Esc cancels. You can also turn off all single-key shortcuts there, if you use speech input or tend to press keys by accident. Your choices are saved in this browser.

## Themes

Open **Settings → Appearance**:

- **Mode:** System, Light or Dark.
- **Theme:** Cobalt (default), Amethyst, Ocean, Forest, Ember, Rose or Graphite.

Each device remembers its own choice.

## Phone and tablet

On phones Powerbox works like an app:

- A bottom tab bar holds Inbox, Sent, Drafts, Archive and Settings, with unread counts.
- A floating button opens Compose.
- The reader and composer open full screen.

To install it, open your Powerbox URL in Safari or Chrome and choose **Add to Home Screen**. It opens without browser chrome, straight to your inbox.

## Signing out

Use the sign-out button next to your email in the sidebar, or **Settings → Account → Sign out**.
