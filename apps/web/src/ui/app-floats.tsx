import { announce, bindDrag, dragThreshold } from '@ui-sdk/core'
import { Button } from '@ui-sdk/react/button'
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
} from '@ui-sdk/react/drawer'
import { Minus, X } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { Icon } from '../apps-model'
import { AppIcon } from './app-icon'
import { useAppPanel } from './app-panel'
import { usePlaces, usePlacesKnown } from './app-places'
import { useAppRun } from './app-run'
import { useIsPhone } from './app-side'
import { WidgetBody } from './app-widget'
import { widgetKey } from './app-widgets'
import {
  change,
  MESSAGE,
  placeAt,
  stack,
  unfloat,
  useBeside,
  useFloats,
  type Float,
} from './float-store'
import { GroupCards } from './message-apps'

const EDGE = 12
/** The reply buttons stay in reach under what floats over a message. */
const REPLY = 76
const NUDGE = 24

type Shown = Float & {
  key: string
  title: string
  icon: { id: string; icon: Icon | null; gate: boolean }
}

/**
 * The widgets someone keeps on screen while they work. They snap to the left
 * or right edge and make room for each other; on a phone each is a button
 * that opens a sheet.
 */
export function Floats({ reading }: { reading: boolean }) {
  const floats = useFloats()
  const { widgets, side } = usePlaces()
  const known = usePlacesKnown()
  const { message } = useBeside()
  const phone = useIsPhone()
  if (!known || !floats.length) return null
  const shown = floats.flatMap((f): Shown[] => {
    const key = widgetKey(f.app, f.widget)
    if (f.widget === MESSAGE) {
      const app = side.find((a) => a.id === f.app)
      // Phones show the same cards under the message.
      return app && message && !phone
        ? [{ ...f, key, title: app.name, icon: app }]
        : []
    }
    // One whose app is off comes back when the app does.
    const w = widgets.find((x) => x.app === f.app && x.id === f.widget)
    return w
      ? [
          {
            ...f,
            key,
            title: w.title,
            icon: { id: w.app, icon: w.icon, gate: w.gate },
          },
        ]
      : []
  })
  if (!shown.length) return null
  const body = (f: Shown) =>
    f.widget === MESSAGE ? (
      <MessageBody app={f.app} message={message!} />
    ) : (
      <WidgetBody app={f.app} widget={f.widget} title={f.title} />
    )
  return phone ? (
    reading ? null : (
      <Sheets shown={shown} body={body} />
    )
  ) : (
    <Desk shown={shown} reading={reading} body={body} />
  )
}

/** An app's cards for the message on screen. */
function MessageBody({ app, message }: { app: string; message: string }) {
  const { groups, failed, reload } = useAppPanel(message)
  const { run, dialog } = useAppRun()
  const group = groups?.find((g) => g.app === app)
  return (
    <>
      {group ? (
        <GroupCards
          group={group}
          onRun={async (a) => {
            await run(app, a.label, a.command, {
              args: a.args,
              messageId: message,
            })
            await reload()
          }}
        />
      ) : (
        <p className="hint">
          {failed
            ? 'It didn’t answer.'
            : groups
              ? 'Nothing on this message.'
              : 'Looking…'}
        </p>
      )}
      {dialog}
    </>
  )
}

type Box = { left: number; right: number; top: number; bottom: number }

function Desk({
  shown,
  reading,
  body,
}: {
  shown: Shown[]
  reading: boolean
  body: (f: Shown) => ReactNode
}) {
  const { width: beside } = useBeside()
  const [stage, setStage] = useState<Box | null>(null)
  const [sizes, setSizes] = useState<Record<string, { w: number; h: number }>>(
    {},
  )
  const [drag, setDrag] = useState<{
    key: string
    x: number
    y: number
  } | null>(null)
  useLayoutEffect(() => {
    const el = document.querySelector('.stage')
    if (!el) return
    const measure = () => {
      const { left, right, top, bottom } = el.getBoundingClientRect()
      setStage({ left, right, top, bottom })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const measured = useCallback(
    (key: string, w: number, h: number) =>
      setSizes((all) =>
        all[key]?.w === w && all[key]?.h === h
          ? all
          : { ...all, [key]: { w, h } },
      ),
    [],
  )
  if (!stage) return null
  const area: Box = {
    left: stage.left + EDGE,
    right: stage.right - beside - EDGE,
    top: stage.top + EDGE,
    bottom: stage.bottom - (reading ? REPLY : EDGE),
  }
  const tops = stack(
    shown.map((f) => ({ ...f, height: sizes[f.key]?.h ?? 0 })),
    area,
  )
  return (
    <div className="floats">
      {shown.map((f) => {
        const size = sizes[f.key]
        const at =
          drag?.key === f.key
            ? drag
            : {
                x: f.side === 'left' ? area.left : area.right - (size?.w ?? 0),
                y: tops[f.key],
              }
        return (
          <FloatBox
            key={f.key}
            float={f}
            at={at}
            ready={!!size}
            dragging={drag?.key === f.key}
            room={area.bottom - area.top}
            onSize={measured}
            onDrag={(x, y) => setDrag({ key: f.key, x, y })}
            onDrop={(x, y, over) => {
              setDrag(null)
              if (f.widget === MESSAGE && over) return unfloat(f.app, f.widget)
              const w = size?.w ?? 0
              change(f.app, f.widget, {
                side:
                  x + w / 2 < (area.left + area.right) / 2 ? 'left' : 'right',
                y: placeAt(y, size?.h ?? 0, area),
              })
            }}
            onCancel={() => setDrag(null)}
            onNudge={(dx, dy) => {
              if (dx) {
                const side = dx < 0 ? 'left' : 'right'
                change(f.app, f.widget, { side })
                announce(`${f.title}, ${side} edge`)
              } else
                change(f.app, f.widget, {
                  y: placeAt(tops[f.key] + dy * NUDGE, size?.h ?? 0, area),
                })
            }}
          >
            {body(f)}
          </FloatBox>
        )
      })}
    </div>
  )
}

/** Whether the pointer is over the apps beside the message. */
const overSide = (e: PointerEvent) => {
  const box = document.querySelector('.appSide')?.getBoundingClientRect()
  return (
    !!box &&
    e.clientX >= box.left &&
    e.clientX <= box.right &&
    e.clientY >= box.top &&
    e.clientY <= box.bottom
  )
}

function FloatBox({
  float: f,
  at,
  ready,
  dragging,
  room,
  onSize,
  onDrag,
  onDrop,
  onCancel,
  onNudge,
  children,
}: {
  float: Shown
  at: { x: number; y: number }
  /** Its size is known, so it's where it belongs. */
  ready: boolean
  dragging: boolean
  room: number
  onSize: (key: string, w: number, h: number) => void
  onDrag: (x: number, y: number) => void
  onDrop: (x: number, y: number, overSide: boolean) => void
  onCancel: () => void
  onNudge: (dx: number, dy: number) => void
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const grip = useRef<HTMLButtonElement>(null)
  const stop = useRef<(() => void) | undefined>(undefined)
  const moved = useRef(false)
  /** Which one had focus when it folded or unfolded. */
  const refocus = useRef(false)
  useEffect(() => () => stop.current?.(), [])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => onSize(f.key, el.offsetWidth, el.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [f.key, onSize])
  useEffect(() => {
    if (refocus.current) grip.current?.focus()
    refocus.current = false
  }, [f.min])
  const fold = (min: boolean) => {
    refocus.current = true
    change(f.app, f.widget, { min })
  }
  const press = (e: React.PointerEvent<HTMLElement>) => {
    const el = box.current
    if (e.button !== 0 || !el) return
    // Its own buttons are for pressing.
    const button = (e.target as Element).closest('button')
    if (button && button !== grip.current) return
    const from = el.getBoundingClientRect()
    const [dx, dy] = [e.clientX - from.left, e.clientY - from.top]
    let x = from.left
    let y = from.top
    moved.current = false
    stop.current?.()
    stop.current = bindDrag(e.currentTarget, e.nativeEvent, {
      threshold: dragThreshold,
      cancelOnEscape: true,
      onStart: () => {
        moved.current = true
      },
      onMove: (p) => {
        x = p.x - dx
        y = p.y - dy
        onDrag(x, y)
        document
          .querySelector('.appSide')
          ?.toggleAttribute(
            'data-drop',
            f.widget === MESSAGE && overSide(p.event),
          )
      },
      onEnd: (event, canceled) => {
        document.querySelector('.appSide')?.removeAttribute('data-drop')
        if (!moved.current) return
        if (canceled) onCancel()
        else onDrop(x, y, overSide(event))
      },
    })
  }
  const keys = (e: React.KeyboardEvent) => {
    const step = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[e.key]
    if (!step || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    // The list behind it uses the arrows too.
    e.stopPropagation()
    onNudge(step[0], step[1])
  }
  const help = 'Drag it, or use the arrow keys, to move it'
  return (
    <div
      ref={box}
      className="float"
      data-min={f.min || undefined}
      data-dragging={dragging || undefined}
      data-ready={ready || undefined}
      style={
        {
          transform: `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`,
          '--room': room + 'px',
        } as React.CSSProperties
      }
      role={f.min ? undefined : 'region'}
      aria-label={f.min ? undefined : f.title}
    >
      {f.min ? (
        <Button
          ref={grip}
          className="floatBubble"
          aria-label={`Open ${f.title}`}
          aria-expanded={false}
          aria-description={help}
          title={f.title}
          onPointerDown={press}
          onKeyDown={keys}
          onClick={() => {
            // Letting go after a drag isn't a press.
            if (moved.current) moved.current = false
            else fold(false)
          }}
        >
          <AppIcon app={f.icon} />
        </Button>
      ) : (
        <>
          <header className="floatHead" onPointerDown={press}>
            <Button
              ref={grip}
              className="floatGrip"
              aria-label={'Move ' + f.title}
              aria-description={help}
              title={help}
              onKeyDown={keys}
            >
              <AppIcon app={f.icon} size="small" />
              <span>{f.title}</span>
            </Button>
            <Button
              className="ghost icon small"
              aria-label={`Fold ${f.title}`}
              title="Fold"
              onClick={() => fold(true)}
            >
              <Minus size={16} />
            </Button>
            <Button
              className="ghost icon small"
              aria-label={`Close ${f.title}`}
              title="Close"
              onClick={() => unfloat(f.app, f.widget)}
            >
              <X size={16} />
            </Button>
          </header>
          <div className="floatBody">{children}</div>
        </>
      )}
    </div>
  )
}

function Sheets({
  shown,
  body,
}: {
  shown: Shown[]
  body: (f: Shown) => ReactNode
}) {
  const [open, setOpen] = useState<string | null>(null)
  const current = shown.find((f) => f.key === open)
  return (
    <>
      <div className="floatBubbles">
        {shown.map((f) => (
          <Button
            key={f.key}
            className="floatBubble"
            aria-label={`Open ${f.title}`}
            onClick={() => setOpen(f.key)}
          >
            <AppIcon app={f.icon} />
          </Button>
        ))}
      </div>
      <Drawer open={!!current} onOpenChange={(next) => !next && setOpen(null)}>
        <DrawerBackdrop className="floatBackdrop" />
        <DrawerContent className="floatSheet">
          <span className="floatSheetGrip" aria-hidden="true" />
          {current && (
            <>
              <header className="floatHead">
                <AppIcon app={current.icon} size="small" />
                <DrawerTitle>{current.title}</DrawerTitle>
                <Button
                  className="ghost small"
                  onClick={() => {
                    setOpen(null)
                    unfloat(current.app, current.widget)
                  }}
                >
                  Stop floating
                </Button>
                <DrawerClose className="ghost icon small" aria-label="Close">
                  <X size={17} />
                </DrawerClose>
              </header>
              <div className="floatBody">{body(current)}</div>
            </>
          )}
        </DrawerContent>
      </Drawer>
    </>
  )
}
