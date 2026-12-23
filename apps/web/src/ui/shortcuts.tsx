import {
  HotkeysProvider,
  useAppHotkeyList,
  useAppHotkeys,
  useCustomHotkeys,
  useFormatForDisplay,
  useHotkey,
  useHotkeyRecorder,
  isHotkeySequence,
  type DisplayHotkeyChord,
  type Hotkey,
} from '@tanstack/react-hotkeys'
import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { X } from 'lucide-react'
import { useId, useState, useSyncExternalStore } from 'react'
import {
  isSingleKey,
  setSingleKeys,
  useSingleKeys,
  type AppHotkeyKey,
} from './hotkeys'
import { toast } from './toast'

/** Whether an app hotkey may fire, honouring the single-key switch. */
export function useShortcutOn(id: AppHotkeyKey) {
  const hotkey = useAppHotkeys()[id].hotkey
  const single = useSingleKeys()
  return single || !isSingleKey(hotkey)
}

/** The search box registers itself here so `/` can focus it from anywhere. */
export const searchField: { current: HTMLInputElement | null } = {
  current: null,
}

/** Key caps for a chord or sequence, in the user's platform's notation. */
export function Keys({ hotkey }: { hotkey: Hotkey | null }) {
  const format = useFormatForDisplay()
  if (!hotkey) return <span className="keysNone">Not set</span>
  const steps: string[][] = isHotkeySequence(hotkey)
    ? format(hotkey, { parts: true })
    : [format(hotkey as DisplayHotkeyChord, { parts: true })]
  return (
    <span className="keys">
      {steps.map((parts, i) => (
        <span key={i} className="keyStep">
          {i > 0 && <span className="keyThen">then</span>}
          {parts.map((p, j) => (
            <kbd key={j}>{p}</kbd>
          ))}
        </span>
      ))}
    </span>
  )
}

/* The ? cheat sheet. */

let helpOpen = false
const helpListeners = new Set<() => void>()
export function setHelpOpen(open: boolean) {
  helpOpen = open
  for (const l of helpListeners) l()
}
const useHelpOpen = () =>
  useSyncExternalStore(
    (l) => {
      helpListeners.add(l)
      return () => helpListeners.delete(l)
    },
    () => helpOpen,
    () => false,
  )

function useGroups() {
  const list = useAppHotkeyList()
  const groups = new Map<string, typeof list>()
  for (const item of list) {
    const group = item.appHotkey.meta?.group ?? 'Other'
    groups.set(group, [...(groups.get(group) ?? []), item])
  }
  return [...groups]
}

export function ShortcutHelp() {
  const open = useHelpOpen()
  const scope = 'shortcut-help-' + useId()
  return (
    <Dialog open={open} onOpenChange={setHelpOpen}>
      <DialogBackdrop className="backdrop" />
      <DialogContent className="dialog shortcutDialog">
        {open && (
          <HotkeysProvider scope={scope} exclusive>
            <HelpBody />
          </HotkeysProvider>
        )}
      </DialogContent>
    </Dialog>
  )
}

function HelpBody() {
  const appHotkeys = useAppHotkeys()
  const single = useSingleKeys()
  // The same keys close the sheet (the page's copy is suspended while open).
  useHotkey(appHotkeys['app.help'], () => setHelpOpen(false))
  const groups = useGroups()
  return (
    <>
      <div className="shortcutHead">
        <DialogTitle>Keyboard shortcuts</DialogTitle>
        <DialogClose aria-label="Close" className="ghost icon small">
          <X size={16} />
        </DialogClose>
      </div>
      <DialogDescription>
        {single
          ? 'Change them in Settings → Keyboard shortcuts.'
          : 'Single-key shortcuts are off. Turn them on in Settings → Keyboard shortcuts.'}
      </DialogDescription>
      <div className="shortcutGroups">
        {groups.map(([group, items]) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {items.map(({ appHotkey }) => (
                <div
                  key={appHotkey.id}
                  data-off={
                    (!single && isSingleKey(appHotkey.hotkey)) || undefined
                  }
                >
                  <dt>{appHotkey.meta?.name}</dt>
                  <dd>
                    <Keys hotkey={appHotkey.hotkey} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </>
  )
}

/* Settings → Keyboard shortcuts. */

export function ShortcutSettings() {
  const single = useSingleKeys()
  const groups = useGroups()
  const { resetCustomHotkeys } = useCustomHotkeys()
  const anyCustom = groups.some(([, items]) => items.some((i) => i.isCustom))
  return (
    <div className="shortcutSettings">
      <label className="settingRow nowrap">
        <span>
          <b>Single-key shortcuts</b>
          <small>
            Shortcuts without Ctrl or ⌘, such as C to compose and J/K to move.
            Turn off if you use speech input or press keys by accident.
          </small>
        </span>
        <Switch checked={single} onCheckedChange={setSingleKeys}>
          <SwitchThumb />
        </Switch>
      </label>
      {groups.map(([group, items]) => (
        <section key={group} className="shortcutGroup">
          <h3>{group}</h3>
          <ul>
            {items.map(({ appHotkey, isCustom }) => (
              <ShortcutRow
                key={appHotkey.id}
                id={appHotkey.id as AppHotkeyKey}
                custom={isCustom}
              />
            ))}
          </ul>
        </section>
      ))}
      {anyCustom && (
        <Button className="ghost small" onClick={resetCustomHotkeys}>
          Restore all defaults
        </Button>
      )}
    </div>
  )
}

function ShortcutRow({ id, custom }: { id: AppHotkeyKey; custom: boolean }) {
  const appHotkey = useAppHotkeys()[id]
  const { findConflicts, setCustomHotkey, resetCustomHotkey } =
    useCustomHotkeys()
  const [problem, setProblem] = useState('')
  const recorder = useHotkeyRecorder({
    maxSteps: 2,
    idleTimeoutMs: 900,
    validate: (hotkey, context) => {
      const [conflict] = findConflicts(id, hotkey, context)
      return conflict
        ? `Already used by “${conflict.meta?.name ?? conflict.id}”`
        : true
    },
    onReject: (message) => setProblem(String(message || 'Not available')),
    onRecord: (hotkey, context) => {
      setProblem('')
      const conflicts = setCustomHotkey(id, hotkey, context)
      if (conflicts.length)
        setProblem(`Already used by “${conflicts[0].meta?.name}”`)
      else toast(`${appHotkey.meta?.name}: shortcut changed`)
    },
    onClear: () => {
      setCustomHotkey(id, null)
      setProblem('')
    },
    onCancel: () => setProblem(''),
  })
  return (
    <li
      className="shortcutRow"
      data-recording={recorder.isRecording || undefined}
    >
      <span className="shortcutName">
        {appHotkey.meta?.name}
        {problem && <small className="error">{problem}</small>}
      </span>
      <button
        type="button"
        className="shortcutKeys"
        aria-label={`Change shortcut for ${appHotkey.meta?.name}`}
        onClick={() =>
          recorder.isRecording
            ? recorder.cancelRecording()
            : recorder.startRecording()
        }
      >
        {recorder.isRecording ? (
          <span className="recording">Press keys… (Esc to cancel)</span>
        ) : (
          <Keys hotkey={appHotkey.hotkey} />
        )}
      </button>
      {custom && (
        <Button
          className="ghost small"
          onClick={() => {
            resetCustomHotkey(id)
            setProblem('')
          }}
        >
          Reset
        </Button>
      )}
    </li>
  )
}
