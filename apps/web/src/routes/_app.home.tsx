import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import {
  Check,
  GripVertical,
  House,
  LayoutGrid,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Plus,
  X,
} from 'lucide-react'
import { useState } from 'react'
import type { AppWidget, HomeWidget } from '../apps-model'
import { AppIcon } from '../ui/app-icon'
import {
  arrangeHome,
  setOnHome,
  usePlaces,
  usePlacesKnown,
} from '../ui/app-places'
import { WidgetBody } from '../ui/app-widget'
import { widgetKey } from '../ui/app-widgets'
import { float } from '../ui/float-store'
import { toast } from '../ui/toast'
import { WidgetGrid, WidgetGridItem, WidgetHandle } from '../ui/widget-grid'

export const Route = createFileRoute('/_app/home')({
  beforeLoad: ({ context }) => {
    if (!context.session.apps)
      throw redirect({ to: '/mail/$folder', params: { folder: 'inbox' } })
  },
  component: HomePage,
})

const say = (e: Error) => toast(e.message, { type: 'error' })
const keyOf = (h: HomeWidget) => widgetKey(h.app, h.widget)

function HomePage() {
  const { home, widgets } = usePlaces()
  const known = usePlacesKnown()
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const find = (h: HomeWidget) =>
    widgets.find((w) => w.app === h.app && w.id === h.widget)
  const shown = home.flatMap((h) => {
    const widget = find(h)
    return widget ? [{ ...h, key: keyOf(h), info: widget }] : []
  })
  const byKey = new Map(shown.map((s) => [s.key, s]))
  const rest = widgets.filter((w) => !byKey.has(widgetKey(w.app, w.id)))
  // With the last one gone there's nothing left to arrange.
  if (editing && known && !shown.length) setEditing(false)
  const arrange = editing && shown.length > 0
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle homeTitle">
          <div className="domainTitle">
            <h1>Home</h1>
            <small>
              {new Date().toLocaleDateString([], {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              })}
            </small>
          </div>
          {shown.length > 0 && (
            <span className="appPageTools">
              <Button
                className="ghost homeAdd"
                aria-label="Add a widget"
                onClick={() => setAdding(true)}
              >
                <Plus size={17} /> <span>Add</span>
              </Button>
              <Button
                className={editing ? 'primary' : ''}
                aria-pressed={editing}
                onClick={() => setEditing(!editing)}
              >
                {editing ? <Check size={16} /> : <LayoutGrid size={16} />}
                {editing ? 'Done' : 'Arrange'}
              </Button>
            </span>
          )}
        </div>
      </header>
      <div className="homeBody">
        {!known ? (
          <div className="homeGrid" aria-busy="true">
            <span className="visuallyHidden">Loading</span>
          </div>
        ) : !shown.length ? (
          <EmptyHome rest={rest} />
        ) : (
          <>
            {arrange && (
              <p className="hint homeHint">
                Drag a widget by its handle.
                <span className="notPhone">
                  {' '}
                  Or focus the handle and press Space, then the arrow keys.
                </span>
              </p>
            )}
            <WidgetGrid
              className="homeGrid"
              data-editing={arrange || undefined}
              value={shown.map((s) => s.key)}
              label={(key) => byKey.get(key)?.info.title}
              onValueChange={(order) =>
                void arrangeHome(
                  order.flatMap((key) => {
                    const s = byKey.get(key)
                    return s
                      ? [{ app: s.app, widget: s.widget, size: s.size }]
                      : []
                  }),
                ).catch(say)
              }
            >
              {({ order }) =>
                order.map((key) => {
                  const s = byKey.get(key)
                  if (!s) return null
                  return (
                    <WidgetGridItem
                      key={key}
                      value={key}
                      className="widget"
                      data-size={s.size}
                      aria-label={s.info.title}
                    >
                      <WidgetHead
                        info={s.info}
                        size={s.size}
                        editing={arrange}
                        itemKey={key}
                        onSize={() =>
                          void arrangeHome(
                            home.map((h) =>
                              keyOf(h) === key
                                ? {
                                    ...h,
                                    size: h.size === 'wide' ? 'small' : 'wide',
                                  }
                                : h,
                            ),
                          ).catch(say)
                        }
                      />
                      {/* While arranging, a press shouldn't pay an invoice. */}
                      <div className="widgetBody" inert={arrange}>
                        <WidgetBody
                          app={s.app}
                          widget={s.widget}
                          title={s.info.title}
                        />
                      </div>
                    </WidgetGridItem>
                  )
                })
              }
            </WidgetGrid>
          </>
        )}
      </div>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogBackdrop className="backdrop" />
        <DialogContent className="dialog">
          <DialogTitle>Add to Home</DialogTitle>
          {rest.length ? (
            <Tray rest={rest} />
          ) : (
            <p className="hint">
              Everything your apps offer is on your Home.{' '}
              <Link to="/apps" className="link">
                Find more apps
              </Link>
            </p>
          )}
          <div className="dialogActions">
            <DialogClose className="primary">Done</DialogClose>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function WidgetHead({
  info,
  size,
  editing,
  itemKey,
  onSize,
}: {
  info: AppWidget
  size: 'small' | 'wide'
  editing: boolean
  itemKey: string
  onSize: () => void
}) {
  return (
    <header className="widgetHead">
      {editing && (
        <WidgetHandle
          value={itemKey}
          className="widgetGrip"
          aria-label={'Move ' + info.title}
        >
          <GripVertical size={17} />
        </WidgetHandle>
      )}
      <AppIcon
        app={{ id: info.app, icon: info.icon, gate: info.gate }}
        size="small"
      />
      <h2>
        <Link to="/apps/$app" params={{ app: info.app }} title={info.name}>
          {info.title}
        </Link>
      </h2>
      {editing ? (
        <>
          <Button
            className="ghost icon small widgetSize"
            aria-label={`Make ${info.title} ${size === 'wide' ? 'narrower' : 'wider'}`}
            title={size === 'wide' ? 'Make narrower' : 'Make wider'}
            onClick={onSize}
          >
            {size === 'wide' ? (
              <Minimize2 size={16} />
            ) : (
              <Maximize2 size={16} />
            )}
          </Button>
          <Button
            className="ghost icon small"
            aria-label={`Take ${info.title} off Home`}
            title="Take off Home"
            onClick={() => void setOnHome(info.app, info.id, false).catch(say)}
          >
            <X size={17} />
          </Button>
        </>
      ) : (
        <Button
          className="ghost icon small"
          aria-label={`Keep ${info.title} floating`}
          title="Keep floating"
          onClick={() => float(info.app, info.id)}
        >
          <PictureInPicture2 size={16} />
        </Button>
      )}
    </header>
  )
}

function Tray({ rest }: { rest: AppWidget[] }) {
  return (
    <ul className="tray">
      {rest.map((w) => (
        <TrayItem key={widgetKey(w.app, w.id)} widget={w} />
      ))}
    </ul>
  )
}

function TrayItem({ widget: w }: { widget: AppWidget }) {
  const [busy, setBusy] = useState(false)
  return (
    <li>
      <AppIcon app={{ id: w.app, icon: w.icon, gate: w.gate }} />
      <span className="appRowMain">
        <b>{w.title}</b>
        {w.name !== w.title && <small>{w.name}</small>}
      </span>
      <Button
        className="small"
        disabled={busy}
        aria-label={`Add ${w.title} to Home`}
        onClick={() => {
          setBusy(true)
          setOnHome(w.app, w.id, true)
            .catch(say)
            .finally(() => setBusy(false))
        }}
      >
        <Plus size={15} /> Add
      </Button>
    </li>
  )
}

function EmptyHome({ rest }: { rest: AppWidget[] }) {
  return (
    <section className="card homeEmpty">
      <div className="appsEmpty">
        <span className="appsEmptyIcon">
          <House size={24} />
        </span>
        <b>Your day in one place</b>
        <p className="hint">
          {rest.length
            ? 'Pick what you want to see here. powerbox still opens on your inbox.'
            : 'Apps with widgets show up here. None of yours has one yet.'}
        </p>
      </div>
      {rest.length ? (
        <Tray rest={rest} />
      ) : (
        <div className="homeEmptyMore">
          <Link to="/apps" className="button">
            Browse apps
          </Link>
        </div>
      )}
    </section>
  )
}
