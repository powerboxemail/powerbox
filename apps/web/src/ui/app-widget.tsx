import { Button } from '@ui-sdk/react/button'
import { RefreshCcw } from 'lucide-react'
import type { AppHome } from '../apps-model'
import { CardParts, readable, type RunAction } from './app-cards'
import { useAppRun } from './app-run'
import { useWidget } from './app-widgets'

/** What a widget shows, below its title. The same on Home and floating. */
export function WidgetBody({
  app,
  widget,
  title,
  most = 5,
}: {
  app: string
  widget: string
  /** Its title, already shown above: a card that repeats it leaves it out. */
  title: string
  most?: number
}) {
  const { home, reload } = useWidget(app, widget)
  const { run, dialog } = useAppRun()
  return (
    <>
      <WidgetCards
        home={home}
        title={title}
        most={most}
        onRun={async (a) => {
          await run(app, a.label, a.command, { args: a.args })
        }}
        onRetry={() => void reload()}
      />
      {dialog}
    </>
  )
}

function WidgetCards({
  home,
  title,
  most,
  onRun,
  onRetry,
}: {
  home: AppHome | null
  title: string
  most: number
  onRun: RunAction
  onRetry: () => void
}) {
  if (!home)
    return (
      <div className="appSideWait" aria-busy="true">
        <span className="skeleton line long" />
        <span className="skeleton line" />
        <span className="skeleton line long" />
      </div>
    )
  if (home.error)
    return (
      <p className="hint">
        It couldn’t load: {home.error}{' '}
        <Button className="link" onClick={onRetry}>
          <RefreshCcw size={13} /> Try again
        </Button>
      </p>
    )
  if (!home.cards.length) return <p className="hint">Nothing to show.</p>
  return home.cards.map((card, i) => (
    <div className="widgetCard" key={i}>
      {card.title !== title && <h3>{readable(card.title)}</h3>}
      <CardParts card={card} links={home.links} most={most} onRun={onRun} />
    </div>
  ))
}
