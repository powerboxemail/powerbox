import {
  useAppHotkeys,
  useFormatForDisplay,
  useHotkey,
  type DisplayHotkeyChord,
} from '@tanstack/react-hotkeys'
import { Button } from '@ui-sdk/react/button'
import { Zap } from 'lucide-react'
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react'
import type { Session } from '../model'
import { Keys, useShortcutOn } from './shortcuts'
import { toast } from './toast'

type BarProps = { session: Session; open: boolean; onClose: () => void }

// Loaded when the inbox is idle or on first use, so no page waits for it. Not
// `lazy`: React holds back what replaces a Suspense fallback for 300 ms.
let Bar: ComponentType<BarProps> | undefined
const loadBar = () =>
  import('./command-bar').then((m) => {
    Bar = m.CommandBar
  })

let open = false
const listeners = new Set<() => void>()
function setOpen(next: boolean) {
  open = next
  for (const listener of listeners) listener()
}
const useOpen = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => open,
    () => false,
  )

/**
 * Beside the avatar in the sidebar: opens the command bar, for people who'd
 * rather click than press its shortcut. `rail` is the collapsed icon rail.
 */
export function QuickActions({ rail }: { rail: boolean }) {
  const { hotkey } = useAppHotkeys()['app.actions']
  const format = useFormatForDisplay()
  const expanded = useOpen()
  const label = hotkey
    ? `Quick actions (${format(hotkey as DisplayHotkeyChord)})`
    : 'Quick actions'
  return (
    <Button
      className="barButton"
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      onClick={() => setOpen(true)}
    >
      <Zap size={16} />
      {!rail && (
        <>
          <span className="barLabel">Quick actions</span>
          {hotkey && (
            <span className="barKeys" aria-hidden="true">
              <Keys hotkey={hotkey} />
            </span>
          )}
        </>
      )}
    </Button>
  )
}

/** Above every page: the command bar and its shortcut. */
export function QuickActionsBar({ session }: { session: Session }) {
  const shown = useOpen()
  const [, setLoaded] = useState(!!Bar)
  // Once opened it stays mounted, so it can animate out and back in.
  const [used, setUsed] = useState(false)
  if (shown && !used) setUsed(true)

  // While you write, the editor takes ⌘K for a link before it gets here.
  useHotkey(useAppHotkeys()['app.actions'], () => setOpen(!open), {
    enabled: useShortcutOn('app.actions'),
  })

  useEffect(() => {
    const preload = () => void loadBar().catch(() => {})
    // Safari has no requestIdleCallback.
    const idle =
      typeof requestIdleCallback === 'function'
        ? requestIdleCallback(preload, { timeout: 5000 })
        : null
    const timer = idle === null ? setTimeout(preload, 3000) : null
    return () => {
      if (idle !== null) cancelIdleCallback(idle)
      if (timer !== null) clearTimeout(timer)
      open = false
    }
  }, [])

  const waiting = shown && !Bar
  useEffect(() => {
    if (!waiting) return
    let live = true
    loadBar().then(
      () => live && setLoaded(true),
      () => {
        if (!live) return
        setOpen(false)
        toast(
          'Quick actions didn’t load. Check your connection, then try again.',
        )
      },
    )
    return () => {
      live = false
    }
  }, [waiting])

  if (!used || !Bar) return null
  return <Bar session={session} open={shown} onClose={() => setOpen(false)} />
}
