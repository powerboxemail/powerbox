import { useCallback, useEffect, useState } from 'react'
import { Blocks, ChevronRight } from 'lucide-react'
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from '@ui-sdk/react/collapsible'
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import clientEdition from '#edition/client'
import type { AppCommand, PanelGroup } from '../apps-model'
import { api } from '../mail-api'
import { CardView } from './app-cards'
import { AppIcon } from './app-icon'

/** Whether an app assigned to `scope` sees mail to `address`. */
export const inScope = (scope: string[], address: string) =>
  scope.some(
    (s) =>
      s === '*' || s === address || (s.startsWith('@') && address.endsWith(s)),
  )

/**
 * What apps show for one open message: their cards, then the edition's
 * panel. Each open message asks for its own, so an app can speak to any
 * message in a conversation, not only the newest.
 */
export function MessageApps({ message }: { message: string }) {
  const [panel, setPanel] = useState<PanelGroup[]>([])
  // Apps whose cards the edition shows in its own way, for this message.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const hide = useCallback(
    (apps: readonly string[]) => setHidden(new Set(apps)),
    [],
  )
  useEffect(() => {
    let live = true
    setPanel([])
    api<{ items: PanelGroup[] }>(
      'app/panel?' + new URLSearchParams({ message }),
    ).then(
      (r) => live && setPanel(r.items),
      () => {},
    )
    return () => {
      live = false
    }
  }, [message])
  const shown = panel.filter((g) => !hidden.has(g.app))
  const Panel = clientEdition.ConversationPanel
  return (
    // One block, so the message's spacing doesn't split core's rows from the edition's.
    <div className="messageApps">
      {shown.length > 0 && (
        <section className="appPanel" aria-label="From your apps">
          {shown.map((g) => (
            <AppSay key={g.app} group={g} />
          ))}
        </section>
      )}
      {Panel && <Panel message={message} hide={hide} />}
    </div>
  )
}

const TONES = ['danger', 'warning', 'info', 'success'] as const

/**
 * One app's say on a message, folded to a line: its icon, its name and its
 * first card's title in that card's tone. Opening it shows the cards.
 */
function AppSay({ group }: { group: PanelGroup }) {
  const first = group.cards[0]
  // The row takes the most urgent tone among the app's cards.
  const tone = group.error
    ? 'warning'
    : (TONES.find((t) => group.cards.some((c) => (c.tone ?? 'info') === t)) ??
      'info')
  const summary = group.error ? 'Couldn’t run' : (first?.title ?? '')
  const more = group.cards.length > 1 ? ` +${group.cards.length - 1}` : ''
  return (
    <Collapsible className="appSay" data-tone={tone}>
      <CollapsibleTrigger className="appSayToggle">
        <AppIcon
          app={{ id: group.app, icon: group.icon, gate: group.gate }}
          size="small"
        />
        <span className="appSayName">{group.name}</span>
        <span className="appSaySummary">
          {summary}
          {more}
        </span>
        <ChevronRight size={15} className="chevron" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsiblePanel className="appSayPanel">
        <div className="appSayCards">
          {group.error ? (
            <p className="hint">
              {group.name} couldn’t run: {group.error}
            </p>
          ) : (
            group.cards.map((c, i) => <CardView key={i} card={c} />)
          )}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  )
}

/** The app commands that act on one message, in its header. */
export function MessageCommands({
  commands,
  name,
  disabled,
  onRun,
}: {
  commands: AppCommand[]
  name: string
  disabled: boolean
  onRun: (command: AppCommand) => void
}) {
  if (!commands.length) return null
  return (
    <Menu
      onAction={(value) => {
        const c = commands.find((x) => x.app + ':' + x.id === value)
        if (c) onRun(c)
      }}
    >
      <MenuTrigger
        className="button ghost icon small"
        aria-label={'Apps for the message from ' + name}
        title="Apps"
        disabled={disabled}
      >
        <Blocks size={16} />
      </MenuTrigger>
      <MenuContent className="menu" align="end">
        <MenuGroup>
          <MenuGroupLabel className="menuLabel">
            Run on this message
          </MenuGroupLabel>
          {commands.map((c) => (
            <MenuItem key={c.app + c.id} value={c.app + ':' + c.id}>
              <span className="menuText">
                {c.label}
                <small>{c.appName}</small>
              </span>
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </Menu>
  )
}
