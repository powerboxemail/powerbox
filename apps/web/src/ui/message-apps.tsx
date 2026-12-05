import { useCallback, useEffect, useState } from 'react'
import { Blocks } from 'lucide-react'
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
import { CardView } from './apps'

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
    <>
      {shown.length > 0 && (
        <section className="appPanel" aria-label="From your apps">
          {shown.map((g) => (
            <div key={g.app} className="appPanelGroup">
              <h2>{g.name}</h2>
              {g.error ? (
                <p className="hint">
                  {g.name} couldn’t run: {g.error}
                </p>
              ) : (
                g.cards.map((c, i) => <CardView key={i} card={c} />)
              )}
            </div>
          ))}
        </section>
      )}
      {Panel && <Panel message={message} hide={hide} />}
    </>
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
