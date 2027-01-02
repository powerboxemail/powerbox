import { Button } from '@ui-sdk/react/button'
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from '@ui-sdk/react/collapsible'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Textarea } from '@ui-sdk/react/textarea'
import {
  ArrowUp,
  ChevronRight,
  FileCode2,
  LoaderCircle,
  RotateCcw,
  Square,
  Wrench,
} from 'lucide-react'
import { useEffect, useState, type RefObject } from 'react'
import type { BuildMessage } from '../apps-model'
import type { BuildPhase } from './builder-stream'

/** A builder turn while it streams in, and how it ended if it didn't finish. */
export type LiveTurn = {
  phase: BuildPhase
  started: number
  thinking: string
  /** How long it thought, once it started answering. */
  thoughtMs: number | null
  message: string
  /** The code as it's written, or null before the code block starts. */
  code: string | null
  /** Why the first code didn't load, while it fixes it. */
  fix: string | null
  fixMessage: string
  error: string | null
  stopped: boolean
}

export const freshTurn = (): LiveTurn => ({
  phase: 'thinking',
  started: Date.now(),
  thinking: '',
  thoughtMs: null,
  message: '',
  code: null,
  fix: null,
  fixMessage: '',
  error: null,
  stopped: false,
})

const lines = (code: string) => code.split('\n').length

function useSeconds(from: number, running: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return Math.max(1, Math.round(((running ? now : Date.now()) - from) / 1000))
}

function Thought({ turn }: { turn: LiveTurn }) {
  const thinking = turn.thoughtMs === null && !turn.stopped && !turn.error
  const seconds = useSeconds(turn.started, thinking)
  const [open, setOpen] = useState(false)
  // It folds away once the answer starts, unless someone opened it.
  const [touched, setTouched] = useState(false)
  useEffect(() => {
    if (!thinking && !touched) setOpen(false)
  }, [thinking, touched])
  const label = thinking
    ? `Thinking… ${seconds}s`
    : `Thought for ${Math.max(1, Math.round((turn.thoughtMs ?? 0) / 1000))}s`
  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setTouched(true)
      }}
      className="thought"
      data-thinking={thinking || undefined}
    >
      <CollapsibleTrigger className="thoughtToggle" disabled={!turn.thinking}>
        {thinking ? (
          <span className="pulse" aria-hidden="true" />
        ) : (
          <ChevronRight size={14} className="chevron" aria-hidden="true" />
        )}
        {label}
      </CollapsibleTrigger>
      <CollapsiblePanel className="thoughtPanel">
        <p>{turn.thinking}</p>
      </CollapsiblePanel>
    </Collapsible>
  )
}

function CodeChip({
  code,
  writing,
  onShow,
}: {
  /** Shown as a line count; null for an older change. */
  code: string | null
  writing: boolean
  onShow: () => void
}) {
  const n = code === null ? null : lines(code)
  const detail = writing
    ? `Writing · ${n} lines`
    : n === null
      ? 'Changed'
      : `Changed · ${n} lines`
  return (
    <Button
      className="codeChip"
      data-writing={writing || undefined}
      onClick={onShow}
      aria-label={`app.js, ${detail}. Show the code`}
    >
      <FileCode2 size={15} aria-hidden="true" />
      <span>app.js</span>
      <small>{detail}</small>
      {writing && (
        <LoaderCircle size={13} className="spinIcon" aria-hidden="true" />
      )}
    </Button>
  )
}

/** A saved builder message. */
/** A load problem as the owner reads it: no repeated prefix, syntax errors in words. */
export function reason(problem: string) {
  const text = problem.replace(/^The code didn’t load:\s*/, '')
  if (
    /^(Invalid or unexpected token|Unexpected (end of input|token.*)|missing \) .*|Unterminated .*)$/i.test(
      text,
    )
  )
    return `the code has a syntax error (${text}).`
  return text.charAt(0).toLowerCase() + text.slice(1)
}

export function ChatMessage({
  message,
  code,
  problem,
  onShowCode,
  onFix,
}: {
  message: BuildMessage
  /** The current code, when this message made the latest change. */
  code: string | null
  /** Why that code doesn't load, when it doesn't. */
  problem: string | null
  onShowCode: () => void
  onFix: () => void
}) {
  if (message.role === 'user')
    return (
      <li className="chatMessage" data-role="user">
        {message.content}
      </li>
    )
  return (
    <li className="chatTurn">
      {message.fix && (
        <p className="turnStatus" data-tone="warn">
          <Wrench size={14} aria-hidden="true" /> Fixed the first try, which
          didn’t run: {reason(message.fix)}
        </p>
      )}
      <div className="chatMessage" data-role="assistant">
        {message.content}
      </div>
      {message.changed && (
        <CodeChip code={code} writing={false} onShow={onShowCode} />
      )}
      {problem && (
        <div className="turnEnd" data-tone="warn">
          <span>This version doesn’t run: {reason(problem)}</span>
          <Button className="ghost small" onClick={onFix}>
            <Wrench size={14} /> Fix it
          </Button>
        </div>
      )}
    </li>
  )
}

/** The turn being written, word by word, with each step as it happens. */
export function LiveChatTurn({
  turn,
  onShowCode,
  onRetry,
}: {
  turn: LiveTurn
  onShowCode: () => void
  onRetry: () => void
}) {
  const ended = turn.stopped || !!turn.error
  const writing = (part: 'message' | 'code', fixing: boolean) =>
    !ended &&
    !!turn.fix === fixing &&
    (part === 'message' ? turn.phase === 'replying' : turn.phase === 'coding')
  return (
    <li className="chatTurn" aria-busy={!ended}>
      {(turn.thinking || turn.thoughtMs === null) && <Thought turn={turn} />}
      {turn.message && (
        <div className="chatMessage" data-role="assistant">
          {turn.message.trim()}
          {writing('message', false) && (
            <span className="caret" aria-hidden="true" />
          )}
        </div>
      )}
      {turn.fix !== null ? (
        <>
          <p className="turnStatus" data-tone="warn">
            <Wrench size={14} aria-hidden="true" />{' '}
            {/^The (app’s|“)/.test(turn.fix)
              ? turn.fix
              : `It didn’t load: ${turn.fix}`}
            {!ended && ' Fixing it…'}
          </p>
          {turn.fixMessage && (
            <div className="chatMessage" data-role="assistant">
              {turn.fixMessage.trim()}
              {writing('message', true) && (
                <span className="caret" aria-hidden="true" />
              )}
            </div>
          )}
        </>
      ) : null}
      {turn.code !== null && (
        <CodeChip
          code={turn.code}
          writing={!ended && turn.phase === 'coding'}
          onShow={onShowCode}
        />
      )}
      {!ended && turn.phase === 'checking' && (
        <p className="turnStatus">
          <LoaderCircle size={14} className="spinIcon" aria-hidden="true" />{' '}
          Checking that it loads…
        </p>
      )}
      {!ended && turn.fix !== null && turn.phase === 'thinking' && (
        <p className="turnStatus">
          <span className="pulse" aria-hidden="true" /> Thinking…
        </p>
      )}
      {ended && (
        <div className="turnEnd" data-tone={turn.error ? 'error' : undefined}>
          <span>{turn.error ?? 'Stopped.'}</span>
          <Button className="ghost small" onClick={onRetry}>
            <RotateCcw size={14} /> Try again
          </Button>
        </div>
      )}
    </li>
  )
}

/** The prompt box: grows with its text, Enter sends, and Stop while it writes. */
export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  streaming,
  placeholder,
  input,
}: {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  onStop: () => void
  streaming: boolean
  placeholder: string
  input: RefObject<HTMLTextAreaElement | null>
}) {
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        onSend()
      }}
    >
      <Field>
        <FieldLabel className="visuallyHidden">
          Message to the builder
        </FieldLabel>
        <Textarea
          ref={input}
          autoResize
          rows={1}
          value={value}
          onValueChange={onChange}
          placeholder={placeholder}
          onKeyDown={(e) => {
            // On touch keyboards Enter starts a new line; the button sends.
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              !matchMedia('(pointer: coarse)').matches
            ) {
              e.preventDefault()
              if (!streaming) onSend()
            } else if (e.key === 'Escape' && streaming) {
              e.preventDefault()
              onStop()
            }
          }}
        />
      </Field>
      <div className="composerBar">
        <span className="composerHint" aria-hidden="true">
          {streaming ? (
            <>
              <kbd>esc</kbd> to stop
            </>
          ) : (
            <>
              <kbd>↵</kbd> to send · <kbd>⇧</kbd>
              <kbd>↵</kbd> for a new line
            </>
          )}
        </span>
        {streaming ? (
          <Button
            className="composerSend stop"
            onClick={onStop}
            aria-label="Stop"
          >
            <Square size={13} fill="currentColor" />
          </Button>
        ) : (
          <Button
            type="submit"
            className="primary composerSend"
            disabled={!value.trim()}
            aria-label="Send"
          >
            <ArrowUp size={18} />
          </Button>
        )}
      </div>
    </form>
  )
}

export function Suggestions({
  items,
  onPick,
}: {
  items: string[]
  onPick: (text: string) => void
}) {
  if (!items.length) return null
  return (
    <div className="suggestions" role="group" aria-label="Suggestions">
      {items.map((s) => (
        <Button key={s} className="suggestion" onClick={() => onPick(s)}>
          {s}
        </Button>
      ))}
    </div>
  )
}
