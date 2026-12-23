import {
  defineAppHotkeys,
  HotkeysProvider,
  type CustomHotkeys,
} from '@tanstack/react-hotkeys'
import { useSyncExternalStore, type ReactNode } from 'react'

/**
 * Every keyboard shortcut, declared once. Components register these by id
 * where the action lives; the cheat sheet (?) and Settings → Keyboard read the
 * same list, and users can rebind any of them.
 */
export const appHotkeys = defineAppHotkeys({
  'app.compose': { hotkey: 'C', meta: { name: 'Compose', group: 'General' } },
  'app.search': {
    hotkey: '/',
    meta: { name: 'Search mail', group: 'General' },
  },
  'app.help': {
    hotkey: '?',
    meta: { name: 'Keyboard shortcuts', group: 'General' },
  },
  'app.actions': {
    hotkey: 'Mod+K',
    meta: { name: 'Quick actions', group: 'General' },
  },
  'app.sidebar': {
    hotkey: '[',
    meta: { name: 'Collapse / expand sidebar', group: 'General' },
  },
  'go.inbox': {
    hotkey: ['G', 'I'],
    meta: { name: 'Go to Inbox', group: 'Navigation' },
  },
  'go.starred': {
    hotkey: ['G', 'S'],
    meta: { name: 'Go to Starred', group: 'Navigation' },
  },
  'go.sent': {
    hotkey: ['G', 'T'],
    meta: { name: 'Go to Sent', group: 'Navigation' },
  },
  'go.drafts': {
    hotkey: ['G', 'D'],
    meta: { name: 'Go to Drafts', group: 'Navigation' },
  },
  'go.scheduled': {
    hotkey: ['G', 'L'],
    meta: { name: 'Go to Scheduled', group: 'Navigation' },
  },
  'go.snoozed': {
    hotkey: ['G', 'B'],
    meta: { name: 'Go to Snoozed', group: 'Navigation' },
  },
  'go.trash': {
    hotkey: ['G', 'X'],
    meta: { name: 'Go to Trash', group: 'Navigation' },
  },
  'go.archive': {
    hotkey: ['G', 'A'],
    meta: { name: 'Go to Archive', group: 'Navigation' },
  },
  'go.outbox': {
    hotkey: ['G', 'O'],
    meta: { name: 'Go to Outbox', group: 'Navigation' },
  },
  'go.settings': {
    hotkey: ['G', 'P'],
    meta: { name: 'Go to Settings', group: 'Navigation' },
  },
  'list.next': {
    hotkey: 'J',
    meta: { name: 'Next conversation', group: 'Conversations' },
  },
  'list.prev': {
    hotkey: 'K',
    meta: { name: 'Previous conversation', group: 'Conversations' },
  },
  'list.open': {
    hotkey: 'O',
    meta: { name: 'Open conversation', group: 'Conversations' },
  },
  'list.back': {
    hotkey: 'U',
    meta: { name: 'Back to list', group: 'Conversations' },
  },
  'list.olderPage': {
    hotkey: 'N',
    meta: { name: 'Older page', group: 'Conversations' },
  },
  'list.newerPage': {
    hotkey: 'P',
    meta: { name: 'Newer page', group: 'Conversations' },
  },
  'list.select': {
    hotkey: 'X',
    meta: { name: 'Select conversation', group: 'Conversations' },
  },
  'list.selectAll': {
    hotkey: ['*', 'A'],
    meta: { name: 'Select all on this page', group: 'Conversations' },
  },
  'list.selectNone': {
    hotkey: ['*', 'N'],
    meta: { name: 'Clear selection', group: 'Conversations' },
  },
  'mail.reply': {
    hotkey: 'R',
    meta: { name: 'Reply', group: 'Conversations' },
  },
  'mail.replyAll': {
    hotkey: 'A',
    meta: { name: 'Reply all', group: 'Conversations' },
  },
  'mail.forward': {
    hotkey: 'F',
    meta: { name: 'Forward', group: 'Conversations' },
  },
  'mail.archive': {
    hotkey: 'E',
    meta: { name: 'Archive / move to Inbox', group: 'Conversations' },
  },
  'mail.star': {
    hotkey: 'S',
    meta: { name: 'Star / unstar', group: 'Conversations' },
  },
  'mail.read': {
    hotkey: 'Shift+I',
    meta: { name: 'Mark as read', group: 'Conversations' },
  },
  'mail.unread': {
    hotkey: 'Shift+U',
    meta: { name: 'Mark as unread', group: 'Conversations' },
  },
  'mail.trash': {
    hotkey: '#',
    meta: { name: 'Move to Trash', group: 'Conversations' },
  },
  'mail.spam': {
    hotkey: '!',
    meta: { name: 'Report spam', group: 'Conversations' },
  },
  'mail.snooze': {
    hotkey: 'B',
    meta: { name: 'Snooze', group: 'Conversations' },
  },
  'mail.mute': {
    hotkey: 'M',
    meta: { name: 'Mute / unmute', group: 'Conversations' },
  },
  'compose.send': {
    hotkey: 'Mod+Enter',
    meta: { name: 'Send', group: 'Writing' },
  },
  'compose.schedule': {
    hotkey: 'Mod+Shift+Enter',
    meta: { name: 'Send later', group: 'Writing' },
  },
  'compose.close': {
    hotkey: 'Escape',
    meta: { name: 'Save and close draft', group: 'Writing' },
  },
  'compose.minimize': {
    hotkey: 'Mod+Shift+M',
    meta: { name: 'Minimise draft', group: 'Writing' },
  },
  'editor.bold': {
    hotkey: 'Mod+B',
    meta: { name: 'Bold', group: 'Writing' },
  },
  'editor.italic': {
    hotkey: 'Mod+I',
    meta: { name: 'Italic', group: 'Writing' },
  },
  'editor.underline': {
    hotkey: 'Mod+U',
    meta: { name: 'Underline', group: 'Writing' },
  },
  'editor.strike': {
    hotkey: 'Mod+Shift+X',
    meta: { name: 'Strikethrough', group: 'Writing' },
  },
  'editor.link': {
    hotkey: 'Mod+K',
    meta: { name: 'Insert or edit link', group: 'Writing' },
  },
  'editor.numbered': {
    hotkey: 'Mod+Shift+7',
    meta: { name: 'Numbered list', group: 'Writing' },
  },
  'editor.bulleted': {
    hotkey: 'Mod+Shift+8',
    meta: { name: 'Bulleted list', group: 'Writing' },
  },
  'editor.quote': {
    hotkey: 'Mod+Shift+9',
    meta: { name: 'Quote', group: 'Writing' },
  },
  'editor.indent': {
    hotkey: 'Mod+]',
    meta: { name: 'Indent more', group: 'Writing' },
  },
  'editor.outdent': {
    hotkey: 'Mod+[',
    meta: { name: 'Indent less', group: 'Writing' },
  },
  'editor.superscript': {
    hotkey: 'Mod+.',
    meta: { name: 'Superscript', group: 'Writing' },
  },
  'editor.subscript': {
    hotkey: 'Mod+,',
    meta: { name: 'Subscript', group: 'Writing' },
  },
  'editor.clear': {
    hotkey: 'Mod+\\',
    meta: { name: 'Clear formatting', group: 'Writing' },
  },
})

declare module '@tanstack/react-hotkeys' {
  interface Register {
    appHotkeys: typeof appHotkeys
  }
}

export type AppHotkeyKey = keyof typeof appHotkeys

/* Preferences: rebinds and the single-key on/off switch (WCAG 2.1.4). */

const CUSTOM = 'powerbox.hotkeys'
const SINGLE = 'powerbox.hotkeys.single'
const listeners = new Set<() => void>()
const read = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Private mode: preferences last until reload.
  }
}
let singleKeys = read(SINGLE, true)
const initialCustom = read<CustomHotkeys<typeof appHotkeys> | null>(
  CUSTOM,
  null,
)

/** Whether single-key shortcuts (C, J, G then I, …) are on. */
export function useSingleKeys() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => singleKeys,
    () => true,
  )
}
export function setSingleKeys(on: boolean) {
  singleKeys = on
  write(SINGLE, on)
  for (const l of listeners) l()
}

/** True for shortcuts made of plain keys, which the user can switch off. */
export function isSingleKey(hotkey: unknown): boolean {
  if (Array.isArray(hotkey)) return true
  if (typeof hotkey !== 'string') return false
  return !/(^|\+)(Mod|Control|Meta|Alt)\+/.test(hotkey) && hotkey !== 'Escape'
}

export function AppHotkeys({ children }: { children: ReactNode }) {
  return (
    <HotkeysProvider
      appHotkeys={appHotkeys}
      customHotkeys={initialCustom ?? undefined}
      onCustomHotkeysChange={(custom) => write(CUSTOM, custom)}
      defaultOptions={{
        // ui-sdk menus and dialogs handle their own Escape and arrow keys.
        hotkey: { ignoreDefaultPrevented: true, conflictBehavior: 'allow' },
      }}
    >
      {children}
    </HotkeysProvider>
  )
}
