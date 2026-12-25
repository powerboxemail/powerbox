import { useNavigate, useRouterState } from '@tanstack/react-router'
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
  Blocks,
  House,
  Keyboard,
  Pencil,
  Search,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import clientEdition from '#edition/client'
import type { Session } from '../model'
import { composeNew } from './compose-store'
import { oneAddress } from '../inbox-scope'
import { folders } from './data'
import { editionSections, sections } from './settings-sections'
import { setHelpOpen } from './shortcuts'

type Entry = {
  value: string
  label: string
  detail?: string
  keywords?: string[]
  Icon: LucideIcon
  run: () => unknown
}

/**
 * The command bar, on ⌘K: things to do and places to go, in one searchable
 * list. On a phone it's a sheet.
 */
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
  // The address on screen writes the message, as it does with C.
  const scope = useRouterState({
    select: (s) => (s.location.search as { in?: string }).in,
  })
  const from = oneAddress(scope)
  const [query, setQuery] = useState('')
  // Each time it opens, it starts with an empty search.
  useEffect(() => {
    if (open) setQuery('')
  }, [open])

  const groups: { label: string; entries: Entry[] }[] = [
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
      ],
    },
    {
      label: 'Go to',
      entries: [
        ...folders.map((f) => ({
          value: 'folder:' + f.key,
          label: f.name,
          keywords: ['folder', 'mail'],
          Icon: f.Icon,
          run: () =>
            navigate({ to: '/mail/$folder', params: { folder: f.key } }),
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
    // Pages the edition adds to Settings, under its own heading there too.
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
        // Some pages are only for admins, like the audit log.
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
              aria-label="Search actions, folders and settings"
              placeholder="Search actions, folders and settings…"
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
