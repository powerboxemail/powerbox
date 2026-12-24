import { Button } from '@ui-sdk/react/button'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover'
import { Blocks, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type {
  AppPlaces,
  CardAction,
  PanelGroup,
  Writes,
  Writing,
} from '../apps-model'
import { api } from '../mail-api'
import { CardParts, readable } from './app-cards'
import { AppIcon } from './app-icon'
import { usePlaces } from './app-places'
import { useAppRun } from './app-run'
import type { EditorHandle } from './editor'
import { inScope } from './message-apps'
import { toast } from './toast'

type App = AppPlaces['compose'][number]
type Tool = App['commands'][number]

type Message = Omit<Writing, 'written' | 'selection'> & {
  /** Whether apps are on and the message can be changed. */
  on: boolean
  /** It answers a message, rather than forwarding one or starting anew. */
  reply: boolean
  /** What the writer typed, as HTML. */
  written: () => string
  hasText: () => boolean
  editor: RefObject<EditorHandle | null>
  setSubject: (subject: string) => void
  /** Remembers the message now; the answer puts it back. */
  undo: () => () => void
}

/** An app at work on the message, or what it suggests. */
type Work = {
  app: App
  tool: Tool
  /** What was selected when it started. */
  range: Range | null
  writes?: Writes
}

const htmlOf = (range: Range | null) => {
  if (!range) return ''
  const holder: HTMLElement = document.createElement('div')
  holder.appendChild(range.cloneContents() as Node)
  return holder.innerHTML
}

/** Whether a command makes sense for this message at all. */
const fits = (tool: Tool, reply: boolean) =>
  tool.needs === 'reply' ? reply : tool.needs === 'new' ? !reply : true

/**
 * Your apps, while you write: a button that lists what they can do with the
 * message, and a panel for what they suggest. Text goes straight in when it
 * only adds; anything that would replace your words shows first.
 */
export function useComposeApps(message: Message) {
  const { compose } = usePlaces()
  const [open, setOpen] = useState(false)
  const [groups, setGroups] = useState<PanelGroup[] | null>(null)
  const [work, setWork] = useState<Work | null>(null)
  // Answers to a question that was cancelled, or asked again, don't count.
  const turn = useRef(0)
  const { run, dialog } = useAppRun()
  const now = useRef(message)
  now.current = message
  const suggestion = useRef<HTMLDivElement>(null)

  // Under a long quoted message, a suggestion could appear out of sight.
  useEffect(() => {
    if (work)
      suggestion.current?.parentElement?.scrollIntoView({ block: 'nearest' })
  }, [work])

  const apps = message.on
    ? compose.filter((a) => !a.hidden && inScope(a.addresses, message.from))
    : []

  const read = (range: Range | null): Writing => {
    const m = now.current
    return {
      id: m.id,
      from: m.from,
      to: m.to,
      cc: m.cc,
      bcc: m.bcc,
      subject: m.subject,
      attachments: m.attachments,
      parent: m.parent,
      written: m.written(),
      selection: htmlOf(range),
    }
  }

  const load = async () => {
    if (!apps.some((a) => a.cards)) return setGroups([])
    await api<{ items: PanelGroup[] }>('app/compose', {
      draft: read(null),
    }).then(
      (r) => setGroups(r.items),
      () => setGroups((g) => g ?? []),
    )
  }

  const apply = ({ text, replace, subject }: Writes, range: Range | null) => {
    const m = now.current
    const back = m.undo()
    const had = m.hasText()
    if (subject) m.setSubject(subject)
    if (text) {
      const editor = m.editor.current
      if (replace === 'selection' && range) editor?.replaceText(text, range)
      else if (replace || !had) editor?.replaceText(text)
      else editor?.insertText(text)
      // On a phone the keyboard would come up over Undo.
      if (had && matchMedia('(pointer: coarse)').matches)
        (document.activeElement as HTMLElement | null)?.blur()
    }
    if (had && replace)
      toast('Your text was replaced', {
        action: { label: 'Undo', onAction: back },
      })
  }

  /** Whether it would take the place of something you wrote. */
  const replaces = ({ text, replace, subject }: Writes) => {
    const m = now.current
    return (
      (!!text && !!replace && m.hasText()) ||
      (!!subject && !!m.subject.trim() && m.subject.trim() !== subject)
    )
  }

  const start = async (
    app: App,
    tool: Tool,
    range = now.current.editor.current?.selection() ?? null,
  ) => {
    const mine = ++turn.current
    setOpen(false)
    setWork({ app, tool, range })
    let writes: Writes | undefined
    await run(app.id, tool.label, tool.id, {
      draft: read(range),
      onWrites: (w) => (writes = w),
    })
    if (mine !== turn.current) return
    if (writes && replaces(writes)) return setWork({ app, tool, range, writes })
    setWork(null)
    if (writes) apply(writes, range)
  }

  const stop = () => {
    turn.current++
    setWork(null)
  }

  const act = (app: App) => async (action: CardAction) => {
    const range = now.current.editor.current?.selection() ?? null
    let writes: Writes | undefined
    await run(app.id, action.label, action.command, {
      args: action.args ?? {},
      draft: read(range),
      onWrites: (w) => (writes = w),
    })
    if (!writes) return load()
    setOpen(false)
    if (replaces(writes))
      setWork({
        app,
        tool: { id: action.command, label: action.label },
        range,
        writes,
      })
    // Once the menu has given the focus back.
    else setTimeout(() => apply(writes!, range), 60)
  }

  const ready = open && message.hasText()
  const usable = (tool: Tool) =>
    fits(tool, message.reply) &&
    (!tool.needs || tool.needs === 'reply' || ready)
  // What can be used right now comes first.
  const listed = [
    ...apps.filter((a) => a.commands.some(usable)),
    ...apps.filter((a) => !a.commands.some(usable)),
  ]
  const waiting =
    !ready &&
    apps.some((a) =>
      a.commands.some(
        (c) =>
          (c.needs === 'text' || c.needs === 'new') && fits(c, message.reply),
      ),
    )

  const button = apps.length ? (
    <Popover
      presentation="auto"
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) void load()
      }}
    >
      <PopoverTrigger
        className="button ghost icon"
        aria-label="Apps"
        title="Apps"
        disabled={!!work && !work.writes}
      >
        <Blocks size={18} />
      </PopoverTrigger>
      {/* Outside the message's own form: an app's card can hold one. */}
      <PopoverContent
        className="menu composeApps"
        side="top"
        align="start"
        container={typeof document === 'undefined' ? null : document.body}
      >
        <div onSubmit={(e) => e.stopPropagation()}>
          <PopoverTitle className="visuallyHidden">Apps</PopoverTitle>
          {listed.map((app) => {
            const group = groups?.find((g) => g.app === app.id)
            const tools = app.commands.filter((c) => fits(c, message.reply))
            if (!tools.length && (!app.cards || (groups && !group))) return null
            return (
              <section key={app.id} aria-label={app.name}>
                <h3>
                  <AppIcon app={app} size="small" />
                  {app.name}
                </h3>
                {app.cards && !groups && (
                  <span className="skeleton line" aria-hidden="true" />
                )}
                {group?.error && (
                  <p className="hint">Couldn’t run: {group.error}</p>
                )}
                {group?.cards.map((card, i) => (
                  <div key={i} className="composeAppCard">
                    {group.cards.length > 1 && <b>{readable(card.title)}</b>}
                    <CardParts
                      card={card}
                      most={6}
                      links={group.links}
                      onRun={act(app)}
                    />
                  </div>
                ))}
                {!!tools.length && (
                  <ul>
                    {tools.map((tool) => (
                      <li key={tool.id}>
                        <Button
                          className="composeTool"
                          disabled={!usable(tool)}
                          onClick={() => void start(app, tool)}
                        >
                          {tool.label}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )
          })}
          {waiting && (
            <p className="hint">
              Some of these need a few words to work with. Write something
              first.
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  ) : null

  const panel = (
    <>
      {dialog}
      <div
        ref={suggestion}
        className="composeSuggestion"
        role="status"
        hidden={!work}
      >
        {work && (
          <>
            <div className="suggestionHead">
              <AppIcon app={work.app} size="small" />
              <b>{work.tool.label}</b>
              {!work.writes && (
                <Button className="ghost small" onClick={stop}>
                  Cancel
                </Button>
              )}
            </div>
            {!work.writes ? (
              <div className="suggestionWait">
                <span className="visuallyHidden">
                  {work.app.name} is working on it
                </span>
                <span className="skeleton line long" aria-hidden="true" />
                <span className="skeleton line" aria-hidden="true" />
              </div>
            ) : (
              <>
                {work.writes.subject && (
                  <p className="suggestionText">
                    <small>Subject</small>
                    {work.writes.subject}
                  </p>
                )}
                {work.writes.text && (
                  // Scrolls when it's long, so the keyboard must reach it.
                  <p className="suggestionText" tabIndex={0}>
                    {work.writes.text}
                  </p>
                )}
                <div className="suggestionActions">
                  <Button
                    className="primary small"
                    onClick={() => {
                      const { writes, range } = work
                      stop()
                      apply(writes!, range)
                    }}
                  >
                    {!work.writes.text
                      ? 'Use this subject'
                      : work.writes.replace === 'selection' && work.range
                        ? 'Replace selection'
                        : 'Replace my text'}
                  </Button>
                  <Button
                    className="ghost small"
                    onClick={() => void start(work.app, work.tool, work.range)}
                  >
                    <RotateCcw size={14} /> Try again
                  </Button>
                  <Button className="ghost small" onClick={stop}>
                    Discard
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </>
  )
  return { button, panel }
}
