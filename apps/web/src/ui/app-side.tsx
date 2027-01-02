import { useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import {
  Blocks,
  Ellipsis,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  X,
} from 'lucide-react'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import type { Note, PanelGroup } from '../apps-model'
import type { RunAction } from './app-cards'
import { AppIcon } from './app-icon'
import { isQuiet, toneOf, useAppPanel } from './app-panel'
import { setPlace, usePlaces } from './app-places'
import { useAppRun } from './app-run'
import { float, MESSAGE, setBeside, useFloats } from './float-store'
import { AppSay, GroupCards } from './message-apps'
import { toast } from './toast'

/** Wide enough to dock at all, and to start out docked. */
const FITS = 720
const ROOMY = 880
/** The strip of icons (`.appRail`). */
const RAIL = 48
const PHONE = '(max-width: 760px)'
const KEY = 'powerbox.apps.beside'

const phone = () =>
  typeof matchMedia === 'function' && matchMedia(PHONE).matches

/** Phones have no room beside a message; apps show under it there. */
export function useIsPhone() {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof matchMedia !== 'function') return () => {}
      const query = matchMedia(PHONE)
      query.addEventListener('change', onChange)
      return () => query.removeEventListener('change', onChange)
    },
    phone,
    () => false,
  )
}

const stored = () => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

/**
 * How wide an element is. Call it where the element is drawn: a child's
 * effects run before its parent's ref is set.
 */
export function useWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}

const placeOrSay = (id: string, shown: boolean) =>
  setPlace(id, 'side', shown).catch((e: Error) =>
    toast(e.message, { type: 'error' }),
  )

/**
 * Apps beside the conversation, about the message in focus. With room it's a
 * column; without, a strip of icons that opens over the conversation.
 */
export function AppSide({
  message,
  about,
  notes,
  version,
  within,
  width,
}: {
  message: string
  /** Names the message when the conversation has more than one. */
  about: string | null
  /** What apps already say at the top of the message. */
  notes?: Note[]
  version: unknown
  /** What it shares its width with. */
  within: RefObject<HTMLElement | null>
  width: number
}) {
  const [choice, setChoice] = useState(stored)
  const [over, setOver] = useState(false)
  const side = useRef<HTMLElement>(null)
  const { groups, failed, reload } = useAppPanel(message, version)
  const { run, dialog } = useAppRun()
  const { side: apps } = usePlaces()
  const floats = useFloats()
  const navigate = useNavigate()
  const fits = width >= FITS
  const docked = fits && (choice ? choice === '1' : width >= ROOMY)
  const choose = (open: boolean) => {
    if (!fits) return setOver(open)
    setChoice(open ? '1' : '0')
    try {
      localStorage.setItem(KEY, open ? '1' : '0')
    } catch {
      // Private mode: the choice lasts until reload.
    }
  }
  const floating = over && !fits
  useEffect(() => {
    if (!floating) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.stopPropagation()
      setOver(false)
    }
    const press = (e: PointerEvent) => {
      const target = e.target as Element
      // Its own menus and dialogs open outside it.
      if (within.current?.contains(target) && !side.current?.contains(target))
        setOver(false)
    }
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', press)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', press)
    }
  }, [floating, within])

  // Floating widgets follow this message, and keep clear of the panel.
  useLayoutEffect(() => {
    setBeside({
      message: width ? message : null,
      // Open over the message, it covers the strip it came from.
      width: floating ? RAIL : (side.current?.offsetWidth ?? 0),
    })
  })
  useEffect(() => () => setBeside({ message: null, width: 0 }), [])

  if (!width) return null
  const hiddenIds = new Set(apps.filter((a) => a.hidden).map((a) => a.id))
  // Hiding one takes it away at once, before the panel is asked again.
  // One that floats isn't here as well.
  for (const f of floats) if (f.widget === MESSAGE) hiddenIds.add(f.app)
  const shown = (groups?.filter((g) => !hiddenIds.has(g.app)) ?? []).map(
    (g) => ({
      ...g,
      // The note on the message explains it; no need to say it all twice.
      cards: g.cards.map((c) =>
        notes?.some((n) => n.app === g.app && n.title === c.title)
          ? { ...c, body: undefined }
          : c,
      ),
    }),
  )
  const loud = shown.filter((g) => !isQuiet(g))
  const quiet = shown.filter(isQuiet)
  const runIn =
    (g: PanelGroup): RunAction =>
    async (a) => {
      await run(g.app, a.label, a.command, { args: a.args, messageId: message })
      await reload()
    }

  if (!docked && !floating)
    return (
      <aside className="appRail" aria-label="Apps for this message" ref={side}>
        <Button
          className="ghost icon"
          aria-label="Show apps"
          aria-expanded={false}
          title="Show apps"
          onClick={() => choose(true)}
        >
          <PanelRightOpen size={18} />
        </Button>
        {loud.map((g) => {
          const label = `${g.name}: ${g.error ? 'couldn’t run' : g.cards[0]?.title}`
          return (
            <Button
              key={g.app}
              className="ghost icon appRailItem"
              data-tone={toneOf(g)}
              aria-label={label}
              title={label}
              onClick={() => choose(true)}
            >
              <AppIcon
                app={{ id: g.app, icon: g.icon, gate: g.gate }}
                size="small"
              />
            </Button>
          )
        })}
      </aside>
    )
  const hidden = apps.filter((a) => a.hidden)
  return (
    <>
      {/* Keeps its place while the panel is open over the conversation. */}
      {floating && <span className="appRail" aria-hidden="true" />}
      <aside
        className="appSide"
        data-over={floating || undefined}
        aria-label="Apps for this message"
        ref={side}
      >
        <header className="appSideHead">
          <div>
            <h2>Apps</h2>
            {about && <small>{about}</small>}
          </div>
          <Menu
            onAction={(value) => {
              const id = String(value)
              if (id === ':more') void navigate({ to: '/apps' })
              else void placeOrSay(id, true).then(() => reload())
            }}
          >
            <MenuTrigger
              className="button ghost icon small"
              aria-label="Add an app here"
              title="Add an app here"
            >
              <Plus size={17} />
            </MenuTrigger>
            <MenuContent className="menu" align="end">
              {hidden.length > 0 && (
                <>
                  <MenuGroup>
                    <MenuGroupLabel className="menuLabel">
                      Show again
                    </MenuGroupLabel>
                    {hidden.map((a) => (
                      <MenuItem key={a.id} value={a.id}>
                        <AppIcon app={a} size="small" />
                        <span className="menuText">{a.name}</span>
                      </MenuItem>
                    ))}
                  </MenuGroup>
                  <MenuSeparator />
                </>
              )}
              <MenuItem value=":more">
                <Blocks size={17} />
                <span className="menuText">All apps</span>
              </MenuItem>
            </MenuContent>
          </Menu>
          <Button
            className="ghost icon small"
            aria-label="Hide apps"
            aria-expanded
            title="Hide apps"
            onClick={() => choose(false)}
          >
            {floating ? <X size={17} /> : <PanelRightClose size={17} />}
          </Button>
        </header>
        <div className="appSideBody">
          {!groups && !failed && (
            <div className="appSideWait" aria-busy="true">
              <span className="skeleton line" />
              <span className="skeleton line long" />
            </div>
          )}
          {failed && (
            <p className="hint">
              Your apps didn’t answer.{' '}
              <Button className="link" onClick={() => void reload()}>
                Try again
              </Button>
            </p>
          )}
          {groups && !shown.length && !failed && (
            <p className="hint appSideEmpty">
              Your apps have nothing on this message.
            </p>
          )}
          {loud.map((g) => (
            <section
              key={g.app}
              className="sideApp"
              data-tone={toneOf(g)}
              aria-label={g.name}
            >
              <header>
                <AppIcon
                  app={{ id: g.app, icon: g.icon, gate: g.gate }}
                  size="small"
                />
                <h3>{g.name}</h3>
                <Menu
                  onAction={(value) => {
                    if (value === 'open')
                      void navigate({
                        to: '/apps/$app',
                        params: { app: g.app },
                      })
                    else if (value === 'float') float(g.app, MESSAGE)
                    else void placeOrSay(g.app, false)
                  }}
                >
                  <MenuTrigger
                    className="button ghost icon small"
                    aria-label={'More for ' + g.name}
                    title="More"
                  >
                    <Ellipsis size={16} />
                  </MenuTrigger>
                  <MenuContent className="menu" align="end">
                    <MenuItem value="open">
                      <span className="menuText">Open {g.name}</span>
                    </MenuItem>
                    <MenuItem value="float">
                      <span className="menuText">Keep floating</span>
                    </MenuItem>
                    <MenuItem value="hide">
                      <span className="menuText">Hide beside messages</span>
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </header>
              <GroupCards group={g} onRun={runIn(g)} />
            </section>
          ))}
          {quiet.length > 0 && (
            <section className="sideQuiet" aria-label="Nothing to report">
              {quiet.map((g) => (
                <AppSay key={g.app} group={g} onRun={runIn(g)} />
              ))}
            </section>
          )}
        </div>
      </aside>
      {dialog}
    </>
  )
}
