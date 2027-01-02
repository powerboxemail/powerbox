import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandItemIcon,
  CommandItemText,
  CommandList,
} from '@ui-sdk/react/command'
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import {
  Archive,
  Bell,
  BellOff,
  Blocks,
  Clock,
  Forward,
  House,
  Inbox,
  Keyboard,
  Link2,
  Mail as MailIcon,
  Paperclip,
  Pencil,
  Reply,
  ReplyAll,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  StarOff,
  Trash2,
  Undo2,
  UserCheck,
  type LucideIcon,
} from 'lucide-react'
import { useState } from 'react'
import clientEdition from '#edition/client'
import { resolveAppVersion } from '../build'
import type { Folder, Session } from '../model'
import { oneAddress } from '../inbox-scope'
import { compose, composeNew } from './compose-store'
import { folders, isFolder } from './data'
import {
  act,
  askFollowUp,
  askSnooze,
  leavesFolder,
  refreshCounts,
  whenLabel,
  type ActInput,
} from './mail-actions'
import { useOpenConversation } from './open-conversation'
import { editionSections, sections } from './settings-sections'
import { setHelpOpen } from './shortcuts'
import { toast } from './toast'

type Entry = {
  value: string
  label: string
  detail?: string
  keywords?: string[]
  Icon: LucideIcon
  run: () => unknown
}

export function CommandBar({
  session,
  open,
  onClose,
}: {
  session: Session
  open: boolean
  onClose: () => void
}) {
  const navigate = useNavigate()
  const router = useRouter()
  const { scope, currentFolder } = useRouterState({
    select: (s) => {
      const search = s.location.search as { in?: string }
      const match = /^\/mail\/([^/]+)/.exec(s.location.pathname)
      const folder = match?.[1] && isFolder(match[1]) ? match[1] : 'inbox'
      return { scope: search.in, currentFolder: folder as Folder }
    },
  })
  const from = oneAddress(scope)
  const conversation = useOpenConversation()
  const [query, setQuery] = useState('')
  // Reset when opened before the first paint so early typing is not cleared.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setQuery('')
  }

  const runThreadAction = async (
    input: ActInput,
    label: string,
    folder: string,
  ) => {
    try {
      const result = await act(input)
      await router.invalidate()
      void refreshCounts()
      toast(
        label,
        result.undo.length
          ? {
              action: {
                label: 'Undo',
                onAction: async () => {
                  try {
                    for (const step of result.undo) await act(step)
                  } catch (e) {
                    toast((e as Error).message, { type: 'error' })
                  }
                  await router.invalidate()
                  void refreshCounts()
                },
              },
            }
          : undefined,
      )
      if (
        input.action === 'unread' ||
        leavesFolder(input.action, folder, input)
      ) {
        const dest: Folder = isFolder(folder) ? folder : 'inbox'
        await navigate({
          to: '/mail/$folder',
          params: { folder: dest },
          search: scope ? { in: scope } : undefined,
        })
      }
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    }
  }

  const conversationEntries: Entry[] = []
  if (conversation) {
    const { thread, folder, message } = conversation
    const target = { threads: [thread] }
    const subjectHint = conversation.subject || '(No subject)'
    if (folder !== 'outbox') {
      conversationEntries.push(
        {
          value: 'conv:reply',
          label: 'Reply',
          detail: subjectHint,
          keywords: ['conversation', 'respond', 'message'],
          Icon: Reply,
          run: () =>
            compose({ parent: message, mode: 'reply' }, { inline: thread }),
        },
        {
          value: 'conv:replyAll',
          label: 'Reply all',
          detail: subjectHint,
          keywords: ['conversation', 'respond'],
          Icon: ReplyAll,
          run: () =>
            compose({ parent: message, mode: 'replyAll' }, { inline: thread }),
        },
        {
          value: 'conv:forward',
          label: 'Forward',
          detail: subjectHint,
          keywords: ['conversation', 'send'],
          Icon: Forward,
          run: () =>
            compose({ parent: message, mode: 'forward' }, { inline: thread }),
        },
      )
    }
    if (folder === 'inbox' || folder === 'snoozed') {
      conversationEntries.push({
        value: 'conv:archive',
        label: 'Archive conversation',
        detail: subjectHint,
        keywords: ['done', 'clear'],
        Icon: Archive,
        run: () =>
          runThreadAction(
            { action: 'archive', ...target },
            'Conversation archived',
            folder,
          ),
      })
    } else if (folder === 'archive') {
      conversationEntries.push({
        value: 'conv:inbox',
        label: 'Move to Inbox',
        detail: subjectHint,
        keywords: ['unarchive', 'restore'],
        Icon: Inbox,
        run: () =>
          runThreadAction(
            { action: 'inbox', ...target },
            'Conversation moved to Inbox',
            folder,
          ),
      })
    } else if (folder === 'trash') {
      conversationEntries.push({
        value: 'conv:restore',
        label: 'Restore conversation',
        detail: subjectHint,
        keywords: ['untrash', 'recover'],
        Icon: Undo2,
        run: () =>
          runThreadAction(
            { action: 'restore', ...target },
            'Conversation restored',
            folder,
          ),
      })
    } else if (folder === 'quarantine') {
      conversationEntries.push({
        value: 'conv:notspam',
        label: 'Release to Inbox',
        detail: subjectHint,
        keywords: ['not spam', 'unquarantine'],
        Icon: ShieldCheck,
        run: () =>
          runThreadAction(
            { action: 'notspam', ...target },
            'Conversation moved to Inbox',
            folder,
          ),
      })
    }
    if (['inbox', 'archive', 'snoozed'].includes(folder)) {
      conversationEntries.push({
        value: 'conv:snooze',
        label: 'Snooze conversation…',
        detail: subjectHint,
        keywords: ['later', 'defer', 'remind'],
        Icon: Clock,
        run: async () => {
          const until = await askSnooze()
          if (!until) return
          await runThreadAction(
            { action: 'snooze', ...target, until },
            'Snoozed until ' + whenLabel(until),
            folder,
          )
        },
      })
    }
    if (conversation.followUpAt) {
      conversationEntries.push({
        value: 'conv:unremind',
        label: 'Cancel follow-up reminder',
        detail: 'Set for ' + whenLabel(conversation.followUpAt),
        keywords: ['reminder', 'follow up', 'clear'],
        Icon: BellOff,
        run: () =>
          runThreadAction(
            { action: 'unremind', ...target },
            'Follow-up reminder cancelled',
            folder,
          ),
      })
    } else if (folder !== 'outbox' && folder !== 'trash') {
      conversationEntries.push({
        value: 'conv:remind',
        label: 'Remind if no reply…',
        detail: subjectHint,
        keywords: ['follow up', 'reminder', 'nudge'],
        Icon: Bell,
        run: async () => {
          const until = await askFollowUp()
          if (!until) return
          await runThreadAction(
            { action: 'remind', ...target, until },
            'Reminder set for ' + whenLabel(until),
            folder,
          )
        },
      })
    }
    conversationEntries.push(
      conversation.starred
        ? {
            value: 'conv:unstar',
            label: 'Remove star',
            detail: subjectHint,
            keywords: ['unstar', 'favorite'],
            Icon: StarOff,
            run: () =>
              runThreadAction(
                { action: 'unstar', ...target },
                'Star removed',
                folder,
              ),
          }
        : {
            value: 'conv:star',
            label: 'Star conversation',
            detail: subjectHint,
            keywords: ['favorite', 'flag'],
            Icon: Star,
            run: () =>
              runThreadAction(
                { action: 'star', ...target },
                'Starred',
                folder,
              ),
          },
      {
        value: 'conv:unread',
        label: 'Mark as unread',
        detail: subjectHint,
        keywords: ['unread', 'new'],
        Icon: MailIcon,
        run: () =>
          runThreadAction(
            { action: 'unread', ...target },
            'Marked as unread',
            folder,
          ),
      },
    )
    if (folder !== 'trash') {
      conversationEntries.push(
        conversation.muted
          ? {
              value: 'conv:unmute',
              label: 'Unmute conversation',
              detail: subjectHint,
              keywords: ['notifications', 'inbox'],
              Icon: Bell,
              run: () =>
                runThreadAction(
                  { action: 'unmute', ...target },
                  'Conversation unmuted',
                  folder,
                ),
            }
          : {
              value: 'conv:mute',
              label: 'Mute conversation',
              detail: subjectHint,
              keywords: ['silence', 'ignore'],
              Icon: BellOff,
              run: () =>
                runThreadAction(
                  { action: 'mute', ...target },
                  'Conversation muted',
                  folder,
                ),
            },
      )
    }
    if (folder !== 'trash' && folder !== 'outbox') {
      conversationEntries.push({
        value: 'conv:trash',
        label: 'Move to Trash',
        detail: subjectHint,
        keywords: ['delete', 'remove'],
        Icon: Trash2,
        run: () =>
          runThreadAction(
            { action: 'trash', ...target },
            'Conversation moved to Trash',
            folder,
          ),
      })
    }
    conversationEntries.push({
      value: 'conv:copy-link',
      label: 'Copy conversation link',
      detail: subjectHint,
      keywords: ['url', 'share', 'permalink'],
      Icon: Link2,
      run: async () => {
        const href =
          window.location.origin +
          '/mail/' +
          encodeURIComponent(folder) +
          '/' +
          encodeURIComponent(thread)
        await navigator.clipboard?.writeText(href).catch(() => {})
        toast('Link copied')
      },
    })
  }

  const filterEntries: Entry[] = [
    {
      value: 'filter:unread',
      label: 'Unread mail',
      detail: 'is:unread',
      keywords: ['is:unread', 'filter', 'search', 'new'],
      Icon: MailIcon,
      run: () =>
        navigate({
          to: '/mail/$folder',
          params: { folder: 'inbox' },
          search: { q: 'is:unread', ...(scope ? { in: scope } : {}) },
        }),
    },
    {
      value: 'filter:attachments',
      label: 'Messages with attachments',
      detail: 'has:attachment',
      keywords: ['has:attachment', 'filter', 'search', 'files', 'documents', 'pdf'],
      Icon: Paperclip,
      run: () =>
        navigate({
          to: '/mail/$folder',
          params: { folder: 'inbox' },
          search: { q: 'has:attachment', ...(scope ? { in: scope } : {}) },
        }),
    },
    {
      value: 'filter:muted',
      label: 'Muted conversations',
      detail: 'is:muted',
      keywords: ['is:muted', 'filter', 'search', 'silenced'],
      Icon: BellOff,
      run: () =>
        navigate({
          to: '/mail/$folder',
          params: { folder: 'inbox' },
          search: { q: 'in:all is:muted', ...(scope ? { in: scope } : {}) },
        }),
    },
    ...(session.team
      ? [
          {
            value: 'filter:assigned-me',
            label: 'Assigned to me',
            detail: 'assigned:me',
            keywords: ['assigned:me', 'filter', 'search', 'mine', 'owner'],
            Icon: UserCheck,
            run: () =>
              navigate({
                to: '/mail/$folder',
                params: { folder: 'inbox' },
                search: { q: 'assigned:me', ...(scope ? { in: scope } : {}) },
              }),
          },
        ]
      : []),
  ]

  const mailboxEntries: Entry[] =
    session.addresses.length > 1
      ? [
          {
            value: 'scope:all',
            label: 'All inboxes',
            detail: `${session.addresses.length} mailboxes`,
            keywords: ['mailbox', 'switch', 'scope', 'everyone'],
            Icon: Inbox,
            run: () =>
              navigate({
                to: '/mail/$folder',
                params: { folder: currentFolder },
              }),
          },
          ...session.addresses.map((addr) => {
            const id = session.identities.find(
              (i) => i.address.toLowerCase() === addr.toLowerCase(),
            )
            return {
              value: 'scope:' + addr,
              label: addr,
              detail: id?.display_name || 'Switch mailbox',
              keywords: ['mailbox', 'inbox', 'switch', 'scope', 'address'],
              Icon: MailIcon,
              run: () =>
                navigate({
                  to: '/mail/$folder',
                  params: { folder: currentFolder },
                  search: { in: addr },
                }),
            }
          }),
        ]
      : []

  const appVersion = resolveAppVersion(clientEdition.version)
  const groups: { label: string; entries: Entry[] }[] = [
    ...(conversationEntries.length
      ? [{ label: 'Conversation', entries: conversationEntries }]
      : []),
    {
      label: 'Actions',
      entries: [
        {
          value: 'compose',
          label: 'New message',
          keywords: ['compose', 'write', 'email'],
          Icon: Pencil,
          run: () => composeNew(session, { from }),
        },
        {
          value: 'help',
          label: 'Show keyboard shortcuts',
          keywords: ['keys', 'hotkeys', 'help'],
          Icon: Keyboard,
          run: () => setHelpOpen(true),
        },
        {
          value: 'changelog',
          label: 'What’s new',
          detail: `${appVersion.label} v${appVersion.version}`,
          keywords: ['changelog', 'release', 'version', 'updates'],
          Icon: Sparkles,
          run: () =>
            window.open(
              appVersion.changelogUrl,
              '_blank',
              'noopener,noreferrer',
            ),
        },
      ],
    },
    {
      label: 'Quick filters',
      entries: filterEntries,
    },
    ...(mailboxEntries.length
      ? [{ label: 'Switch mailbox', entries: mailboxEntries }]
      : []),
    {
      label: 'Go to',
      entries: [
        ...folders.map((f) => ({
          value: 'folder:' + f.key,
          label: f.name,
          keywords: ['folder', 'mail'],
          Icon: f.Icon,
          run: () =>
            navigate({
              to: '/mail/$folder',
              params: { folder: f.key },
              ...(scope ? { search: { in: scope } } : {}),
            }),
        })),
        ...(session.apps
          ? [
              {
                value: 'home',
                label: 'Home',
                keywords: ['dashboard', 'widgets', 'today'],
                Icon: House,
                run: () => navigate({ to: '/home' }),
              },
              {
                value: 'apps',
                label: 'Apps',
                keywords: ['powerapps', 'install', 'build'],
                Icon: Blocks,
                run: () => navigate({ to: '/apps' }),
              },
            ]
          : []),
      ],
    },
    ...(clientEdition.settings
      ? [
          {
            label: clientEdition.settings.heading,
            entries: editionSections.map((s) => ({
              value: 'edition:' + s.id,
              label: s.label,
              detail: s.hint,
              keywords: ['settings', s.hint, ...(s.keywords ?? [])],
              Icon: s.Icon,
              run: () =>
                navigate({
                  to: '/settings/$section',
                  params: { section: s.id },
                }),
            })),
          },
        ]
      : []),
    {
      label: 'Settings',
      entries: sections
        .filter((s) => session.admin || !('admin' in s && s.admin))
        .map((s) => ({
          value: 'settings:' + s.id,
          label: s.label,
          detail: s.hint,
          keywords: ['settings', 'preferences', s.hint],
          Icon: s.Icon,
          run: () =>
            navigate({
              to: '/settings/$section',
              params: { section: s.id },
            }),
        })),
    },
  ]
  const runs = new Map(
    groups.flatMap((g) => g.entries.map((e) => [e.value, e.run])),
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      presentation="auto"
    >
      <DialogBackdrop className="backdrop commandBackdrop" />
      <DialogContent className="dialog commandBar">
        <DialogTitle className="visuallyHidden">Quick actions</DialogTitle>
        <Command
          query={query}
          onQueryChange={setQuery}
          onAction={(value) => {
            onClose()
            void runs.get(value)?.()
          }}
        >
          <div className="commandSearch">
            <Search size={18} aria-hidden="true" />
            <CommandInput
              aria-label="Search actions, filters, folders and settings"
              placeholder="Search actions, filters, folders and settings…"
              spellCheck={false}
              autoComplete="off"
            />
          </div>
          <CommandEmpty className="commandEmpty">
            {(state) => <>Nothing matches “{state.query}”.</>}
          </CommandEmpty>
          <CommandList className="commandList">
            {groups.map((g) => (
              <CommandGroup key={g.label} className="commandGroup">
                <CommandGroupLabel className="commandGroupLabel">
                  {g.label}
                </CommandGroupLabel>
                {g.entries.map((e) => (
                  <CommandItem
                    key={e.value}
                    value={e.value}
                    label={e.label}
                    keywords={e.keywords}
                    className="commandItem"
                  >
                    <CommandItemIcon className="commandItemIcon">
                      <e.Icon size={17} />
                    </CommandItemIcon>
                    <span className="commandItemText">
                      <CommandItemText>{e.label}</CommandItemText>
                      {e.detail && <small>{e.detail}</small>}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
          <footer className="commandFoot" aria-hidden="true">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> to move
            </span>
            <span>
              <kbd>↵</kbd> to open
            </span>
            <span>
              <kbd>esc</kbd> to close
            </span>
          </footer>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
