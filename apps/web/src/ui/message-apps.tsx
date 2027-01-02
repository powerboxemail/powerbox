import { useCallback, useState } from 'react'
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
import { CardView, readable, type RunAction } from './app-cards'
import { AppIcon } from './app-icon'
import { toneOf, useAppPanel } from './app-panel'
import { useAppRun } from './app-run'

/** Whether an app assigned to `scope` sees mail to `address`. */
export const inScope = (scope: string[], address: string) =>
  scope.some(
    (s) =>
      s === '*' || s === address || (s.startsWith('@') && address.endsWith(s)),
  )

/**
 * What apps show for one open message: their cards, then the edition's
 * panel. Each open message asks for its own, so an app can speak to any
 * message in a conversation, not only the newest. On wider screens the cards
 * sit beside the conversation instead (see AppSide).
 */
export function MessageApps({
  message,
  cards,
  version,
}: {
  message: string
  cards: boolean
  version?: unknown
}) {
  // Apps whose cards the edition shows in its own way, for this message.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const hide = useCallback(
    (apps: readonly string[]) => setHidden(new Set(apps)),
    [],
  )
  const Panel = clientEdition.ConversationPanel
  if (!cards && !Panel) return null
  return (
    // One block, so the message's spacing doesn't split core's rows from the edition's.
    <div className="messageApps">
      {cards && (
        <MessageCards message={message} hidden={hidden} version={version} />
      )}
      {Panel && <Panel message={message} hide={hide} />}
    </div>
  )
}

function MessageCards({
  message,
  hidden,
  version,
}: {
  message: string
  hidden: ReadonlySet<string>
  version?: unknown
}) {
  const { groups, reload } = useAppPanel(message, version)
  const { run, dialog } = useAppRun()
  const shown = groups?.filter((g) => !hidden.has(g.app)) ?? []
  if (!shown.length) return dialog
  return (
    <section className="appPanel" aria-label="From your apps">
      {shown.map((g) => (
        <AppSay
          key={g.app}
          group={g}
          onRun={async (a) => {
            await run(g.app, a.label, a.command, {
              args: a.args,
              messageId: message,
            })
            await reload()
          }}
        />
      ))}
      {dialog}
    </section>
  )
}

/**
 * One app's say on a message, folded to a line: its icon, its name and its
 * first card's title in that card's tone. Opening it shows the cards.
 */
export function AppSay({
  group,
  onRun,
}: {
  group: PanelGroup
  onRun?: RunAction
}) {
  const first = group.cards[0]
  const summary = group.error ? 'Couldn’t run' : (first?.title ?? '')
  const more = group.cards.length > 1 ? ` +${group.cards.length - 1}` : ''
  return (
    <Collapsible className="appSay" data-tone={toneOf(group)}>
      <CollapsibleTrigger className="appSayToggle">
        <AppIcon
          app={{ id: group.app, icon: group.icon, gate: group.gate }}
          size="small"
        />
        <span className="appSayName">{group.name}</span>
        <span className="appSaySummary">
          {readable(summary)}
          {more}
        </span>
        <ChevronRight size={15} className="chevron" aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsiblePanel className="appSayPanel">
        <div className="appSayCards">
          <GroupCards group={group} onRun={onRun} />
        </div>
      </CollapsiblePanel>
    </Collapsible>
  )
}

/** An app's cards for a message, or why there are none. */
export function GroupCards({
  group,
  onRun,
}: {
  group: PanelGroup
  onRun?: RunAction
}) {
  if (group.error)
    return (
      <p className="hint">
        {group.name} couldn’t run: {group.error}
      </p>
    )
  return group.cards.map((c, i) => (
    <CardView key={i} card={c} links={group.links} onRun={onRun} />
  ))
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
