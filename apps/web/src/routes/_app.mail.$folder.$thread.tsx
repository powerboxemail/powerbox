import { createFileRoute, useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@ui-sdk/react/dialog'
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
  Archive,
  ArrowLeft,
  Blocks,
  Download,
  Inbox,
  Paperclip,
  Reply,
  ShieldCheck,
  Star,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Mail } from '../model'
import type { AppCommand, Card, Outcome, PanelGroup } from '../apps-model'
import { CardView, LabelChips, NoteBanner, OutcomeList } from '../ui/apps'
import {
  attachmentsOf,
  flag,
  hue,
  initials,
  loadThread,
  longDate,
} from '../ui/data'
import { toast } from '../ui/toast'
import { api } from '../mail-api'
import { compose, openDraft } from '../ui/compose-store'
import { MessageFrame } from '../ui/message-frame'
import { useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys'
import { useShortcutOn } from '../ui/shortcuts'

export const Route = createFileRoute('/_app/mail/$folder/$thread')({
  loader: ({ params }) => loadThread(params.thread, 0),
  pendingComponent: () => (
    <article className="reader" aria-busy="true">
      <div className="readerBody">
        <span className="skeleton title" />
        <span className="skeleton line" />
        <span className="skeleton line long" />
      </div>
    </article>
  ),
  component: Reader,
})

/** Delivery states worth a label; accepted and received mail needs none. */
const DELIVERY: Record<string, [string, 'warn' | 'info']> = {
  submitting: ['Sending…', 'info'],
  unconfirmed: ['Not confirmed', 'warn'],
}

function Reader() {
  const { folder, thread } = Route.useParams()
  const first = Route.useLoaderData()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const [older, setOlder] = useState<Mail[]>([])
  const [more, setMore] = useState(first.more)
  const [page, setPage] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setOlder([])
    setPage(0)
    setMore(first.more)
  }, [thread, first])
  const messages = [...first.items, ...older].reverse()
  const latest = first.items[0]
  const [panel, setPanel] = useState<PanelGroup[]>([])
  const [commands, setCommands] = useState<AppCommand[]>([])
  const [teachable, setTeachable] = useState<{ id: string; name: string }[]>([])
  const [result, setResult] = useState<{
    title: string
    cards: Card[]
    outcomes: Outcome[]
    error: string | null
  } | null>(null)
  const latestId = latest?.id
  const latestAddress = latest?.address
  useEffect(() => {
    if (!latestId) return
    let live = true
    setPanel([])
    api<{ items: PanelGroup[] }>(
      'app/panel?' + new URLSearchParams({ message: latestId }),
    ).then(
      (r) => live && setPanel(r.items),
      () => {},
    )
    api<{ items: AppCommand[]; knowledge: { id: string; name: string }[] }>(
      'app/commands',
    ).then(
      (r) => {
        if (!live) return
        setCommands(
          r.items.filter(
            (c) =>
              c.context === 'message' &&
              c.addresses.some(
                (s) =>
                  s === '*' ||
                  s === latestAddress ||
                  (s.startsWith('@') && !!latestAddress?.endsWith(s)),
              ),
          ),
        )
        setTeachable(r.knowledge)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [latestId, latestAddress])
  const labels = [...new Set(messages.flatMap((m) => m.labels ?? []))]

  useEffect(() => {
    const unread = first.items.filter((m) => m.unread)
    if (!unread.length) return
    void Promise.all(unread.map((m) => flag(m.id, 'unread', 0)))
      .then(() => router.invalidate())
      .catch(() => {})
  }, [first, router])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const back = () =>
    navigate({ to: '/mail/$folder', params: { folder }, search: (s) => s })

  const movable = messages.filter((m) =>
    ['inbox', 'archive'].includes(m.folder),
  )
  const archived =
    movable.length > 0 && movable.every((m) => m.folder === 'archive')
  const move = (target: 'inbox' | 'archive', list: Mail[]) =>
    Promise.all(list.map((m) => flag(m.id, 'folder', target)))
  const toggleArchive = () =>
    run(async () => {
      const target = archived ? 'inbox' : 'archive'
      await move(target, movable)
      await back()
      await router.invalidate()
      toast(archived ? 'Moved to Inbox' : 'Conversation archived', {
        action: {
          label: 'Undo',
          onAction: async () => {
            await move(archived ? 'archive' : 'inbox', movable)
            await router.invalidate()
          },
        },
      })
    })
  const starred = !!latest?.starred
  const toggleStar = () =>
    run(async () => {
      if (latest) await flag(latest.id, 'starred', starred ? 0 : 1)
      await router.invalidate()
    })

  const keys = useAppHotkeys()
  const replyable = !!latest && ['inbox', 'archive'].includes(latest.folder)
  useHotkey(
    keys['mail.reply'],
    () => void run(() => compose({ parent: latest!.id })),
    { enabled: useShortcutOn('mail.reply') && replyable && !busy },
  )
  useHotkey(keys['mail.archive'], () => void toggleArchive(), {
    enabled: useShortcutOn('mail.archive') && movable.length > 0 && !busy,
  })
  useHotkey(keys['mail.star'], () => void toggleStar(), {
    enabled: useShortcutOn('mail.star') && !!latest && !busy,
  })
  useHotkey(
    keys['mail.unread'],
    () =>
      void run(async () => {
        await flag(latest!.id, 'unread', 1)
        await back()
        await router.invalidate()
        toast('Marked as unread')
      }),
    { enabled: useShortcutOn('mail.unread') && !!latest && !busy },
  )

  if (!latest)
    return (
      <article className="reader">
        <div className="readerEmpty">
          <p>This conversation is no longer available.</p>
          <Button onClick={back}>Back to list</Button>
        </div>
      </article>
    )
  return (
    <article className="reader">
      <header className="readerBar">
        <Button
          aria-label="Back"
          className="ghost icon backButton"
          onClick={back}
        >
          <ArrowLeft size={20} />
        </Button>
        <div className="readerTools">
          {movable.length > 0 && (
            <Button
              className="ghost icon"
              aria-label={archived ? 'Move to Inbox' : 'Archive'}
              title={archived ? 'Move to Inbox' : 'Archive'}
              disabled={busy}
              onClick={toggleArchive}
            >
              {archived ? <Inbox size={19} /> : <Archive size={19} />}
            </Button>
          )}
          <Button
            className="ghost icon"
            aria-label={starred ? 'Remove star' : 'Star'}
            aria-pressed={starred}
            title={starred ? 'Remove star' : 'Star'}
            disabled={busy}
            onClick={toggleStar}
          >
            <Star size={19} fill={starred ? 'currentColor' : 'none'} />
          </Button>
          {(commands.length > 0 || teachable.length > 0) && (
            <Menu
              onAction={async (value) => {
                const [kind, app, command] = String(value).split(':')
                if (kind === 'teach') {
                  await api('app/source', { id: app, kind: 'thread', url: thread })
                  toast('Added to ' + (teachable.find((t) => t.id === app)?.name ?? 'the app') + '’s knowledge', { type: 'success' })
                  return
                }
                const c = commands.find((x) => x.app === app && x.id === command)
                const out = await api<{ cards: Card[]; outcomes: Outcome[]; error: string | null }>(
                  'app/command',
                  { id: app, command, messageId: latest!.id },
                ).catch((e: Error) => ({ cards: [], outcomes: [], error: e.message }))
                setResult({ title: c?.label ?? 'App command', ...out })
                await router.invalidate()
              }}
            >
              <MenuTrigger className="button ghost icon" aria-label="Apps" title="Apps">
                <Blocks size={19} />
              </MenuTrigger>
              <MenuContent className="menu">
                {commands.length > 0 && (
                  <MenuGroup>
                    <MenuGroupLabel className="menuLabel">Commands</MenuGroupLabel>
                    {commands.map((c) => (
                      <MenuItem key={c.app + c.id} value={'run:' + c.app + ':' + c.id}>
                        <span className="menuText">
                          {c.label}
                          <small>{c.appName}</small>
                        </span>
                      </MenuItem>
                    ))}
                  </MenuGroup>
                )}
                {commands.length > 0 && teachable.length > 0 && <MenuSeparator />}
                {teachable.length > 0 && (
                  <MenuGroup>
                    <MenuGroupLabel className="menuLabel">Teach an app this conversation</MenuGroupLabel>
                    {teachable.map((t) => (
                      <MenuItem key={t.id} value={'teach:' + t.id}>
                        <span className="menuText">{t.name}</span>
                      </MenuItem>
                    ))}
                  </MenuGroup>
                )}
              </MenuContent>
            </Menu>
          )}
        </div>
      </header>
      <div className="readerBody">
        <h1 className="readerSubject">{latest.subject || '(No subject)'}</h1>
        {labels.length > 0 && (
          <LabelChips
            labels={labels}
            onRemove={(label) =>
              void run(async () => {
                await Promise.all(
                  messages
                    .filter((m) => m.labels?.includes(label))
                    .map((m) => api('label', { id: m.id, label, add: false })),
                )
                await router.invalidate()
              })
            }
          />
        )}
        {latest.folder === 'quarantine' && (
          <div className="notice warn quarantineBar">
            <p>
              This conversation is in Quarantine. Don’t open links or
              attachments unless you trust the sender.
            </p>
            <Button
              className="small"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const held = messages.filter((m) => m.folder === 'quarantine')
                  await Promise.all(held.map((m) => flag(m.id, 'folder', 'inbox')))
                  await router.invalidate()
                  toast('Moved to Inbox', {
                    action: {
                      label: 'Undo',
                      onAction: async () => {
                        await Promise.all(held.map((m) => flag(m.id, 'folder', 'quarantine')))
                        await router.invalidate()
                      },
                    },
                  })
                })
              }
            >
              <ShieldCheck size={16} /> Release to Inbox
            </Button>
          </div>
        )}
        {more && (
          <Button
            className="ghost olderButton"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const next = await loadThread(thread, page + 1)
                setOlder((o) => [...o, ...next.items])
                setMore(next.more)
                setPage(page + 1)
              })
            }
          >
            Show older messages
          </Button>
        )}
        {messages.map((m) => {
          const files = attachmentsOf(m)
          const outgoing = m.folder === 'sent' || m.folder === 'outbox'
          const name = outgoing ? 'You' : m.sender_name || m.sender
          return (
            <section key={m.id} className="message">
              <header className="messageHead">
                <span
                  className="avatar"
                  style={{ '--h': hue(m.sender) } as React.CSSProperties}
                >
                  {initials(outgoing ? m.address : name)}
                </span>
                <div className="messageWho">
                  <b>{name}</b>
                  <span>
                    {outgoing ? m.address : m.sender} → {m.recipient}
                  </span>
                </div>
                <time dateTime={new Date(m.created_at).toISOString()}>
                  {longDate(m.created_at)}
                  {DELIVERY[m.delivery] && (
                    <em className="pill" data-tone={DELIVERY[m.delivery]![1]}>
                      {DELIVERY[m.delivery]![0]}
                    </em>
                  )}
                </time>
              </header>
              {m.notes?.map((n) => (
                <NoteBanner
                  key={n.id}
                  note={n}
                  onDismiss={() =>
                    void run(async () => {
                      await api('note/dismiss', { id: n.id })
                      await router.invalidate()
                    })
                  }
                />
              ))}
              <MessageFrame message={m} />
              {m.folder === 'outbox' && m.delivery === 'unconfirmed' && (
                <div className="notice warn outboxActions">
                  <p>
                    Cloudflare didn’t confirm this send. Check Email Sending →
                    Activity in the Cloudflare dashboard to see whether it went
                    out.
                  </p>
                  <div>
                    <Button
                      className="small"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await api('outbox', { id: m.id, action: 'sent' })
                          toast('Marked as sent')
                          await back()
                          await router.invalidate()
                        })
                      }
                    >
                      It was sent
                    </Button>
                    <Button
                      className="ghost small"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          const { draft } = await api<{ draft: string }>(
                            'outbox',
                            {
                              id: m.id,
                              action: 'draft',
                            },
                          )
                          openDraft(draft)
                          toast(
                            'Moved to Drafts. Sending it again may deliver it twice.',
                          )
                          await back()
                          await router.invalidate()
                        })
                      }
                    >
                      Move to Drafts
                    </Button>
                  </div>
                </div>
              )}
              {(files.length > 0 || !outgoing) && (
                <div className="files">
                  {files.map((file, i) => (
                    <a
                      className="file"
                      key={file + i}
                      href={
                        '/api/attachment?' +
                        new URLSearchParams({ id: m.id, index: String(i) })
                      }
                    >
                      <Paperclip size={15} />
                      {file}
                    </a>
                  ))}
                  {!outgoing && (
                    <a
                      className="file subtle"
                      href={'/api/original?id=' + encodeURIComponent(m.id)}
                    >
                      <Download size={15} />
                      Original .eml
                    </a>
                  )}
                </div>
              )}
            </section>
          )
        })}
        {panel.length > 0 && (
          <section className="appPanel" aria-label="From your apps">
            {panel.map((g) => (
              <div key={g.app} className="appPanelGroup">
                <h2>{g.name}</h2>
                {g.error ? (
                  <p className="hint">{g.name} couldn’t run: {g.error}</p>
                ) : (
                  g.cards.map((c, i) => <CardView key={i} card={c} />)
                )}
              </div>
            ))}
          </section>
        )}
      </div>
      <Dialog open={!!result} onOpenChange={(open) => !open && setResult(null)}>
        <DialogBackdrop className="backdrop" />
        <DialogContent className="dialog">
          <DialogTitle>{result?.title}</DialogTitle>
          {result?.error && <p className="error">{result.error}</p>}
          {result?.cards.map((c, i) => <CardView key={i} card={c} />)}
          {!!result?.outcomes.length && <OutcomeList outcomes={result.outcomes} />}
          <div className="dialogActions">
            <DialogClose className="primary">Done</DialogClose>
          </div>
        </DialogContent>
      </Dialog>
      {['inbox', 'archive'].includes(latest.folder) && (
        <footer className="replyBar">
          <Button
            className="primary"
            disabled={busy}
            onClick={() => run(() => compose({ parent: latest.id }))}
          >
            <Reply size={17} />
            Reply
          </Button>
        </footer>
      )}
    </article>
  )
}
