import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useParams,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys'
import { Input } from '@ui-sdk/react/input'
import {
  FilePenLine,
  ChevronLeft,
  ChevronRight,
  MailOpen,
  Paperclip,
  Search,
  Star,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DraftSummary, Folder, Mail } from '../model'
import { openDraft } from '../ui/compose-store'
import { LogoMark } from '../ui/brand'
import { LabelChips } from '../ui/apps'
import { ScopeMenu } from '../ui/scope'
import {
  attachmentsOf,
  counterpart,
  folders,
  hue,
  initials,
  isFolder,
  loadDrafts,
  loadMessages,
  flag,
  shortDate,
} from '../ui/data'
import { searchField, useShortcutOn } from '../ui/shortcuts'
import { toast } from '../ui/toast'

type ListSearch = { q?: string; page?: number; in?: string }

export const Route = createFileRoute('/_app/mail/$folder')({
  validateSearch: (search: Record<string, unknown>): ListSearch => ({
    q: typeof search.q === 'string' && search.q ? search.q : undefined,
    page: Number(search.page) > 0 ? Math.floor(Number(search.page)) : undefined,
    in:
      typeof search.in === 'string' && search.in
        ? search.in.toLowerCase()
        : undefined,
  }),
  beforeLoad: ({ params }) => {
    if (!isFolder(params.folder))
      throw redirect({ to: '/mail/$folder', params: { folder: 'inbox' } })
  },
  loaderDeps: ({ search }) => ({
    q: search.q ?? '',
    page: search.page ?? 0,
    scope: search.in ?? '',
  }),
  loader: ({ params, deps, abortController }) =>
    params.folder === 'drafts'
      ? loadDrafts().then((d) => ({
          items: [] as Mail[],
          more: false,
          folder: 'drafts',
          drafts: d.items,
        }))
      : loadMessages(
          params.folder as Folder,
          deps.q,
          deps.page,
          deps.scope,
          abortController.signal,
        ).then((m) => ({ ...m, drafts: [] as DraftSummary[] })),
  // While searching, keep showing the previous results instead of a skeleton.
  pendingMs: 700,
  pendingComponent: ListSkeleton,
  component: MailList,
})

const TIPS: [string, string][] = [
  ['from:', 'Sender name or address'],
  ['to:', 'Recipient'],
  ['subject:', 'Words in the subject'],
  ['"…"', 'Exact phrase'],
  ['-word', 'Leave out'],
  ['has:attachment', 'With files'],
  ['is:unread', 'Also read, starred'],
  ['label:', 'A label you or an app added'],
  ['after:2026-01-31', 'Also before:'],
  ['newer_than:7d', 'd, w, m, y'],
  ['in:all', 'Every folder'],
]

/** Text with search matches (between \u0002 and \u0003) marked. */
function Marked({ text }: { text: string }) {
  const out: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(/\u0002([^\u0003]*)\u0003/g)) {
    out.push(text.slice(last, m.index), <mark key={m.index}>{m[1]}</mark>)
    last = m.index + m[0].length
  }
  out.push(text.slice(last))
  return <>{out}</>
}

function SearchBox({
  folder,
  q,
  onLeave,
}: {
  folder: string
  q: string
  onLeave: () => void
}) {
  const navigate = useNavigate({ from: Route.fullPath })
  const [value, setValue] = useState(q)
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const committed = useRef(q)
  const loading = useRouterState({ select: (s) => s.isLoading })
  const commit = (next: string) => {
    const query = next.trim()
    if (query === committed.current) return
    committed.current = query
    void navigate({
      search: (prev) => ({ ...prev, q: query || undefined, page: undefined }),
      params: { folder },
      replace: true,
    })
  }
  // Results follow typing after a short pause; the server cancels nothing,
  // but the router aborts the request a newer query replaces.
  useEffect(() => {
    const timer = setTimeout(() => commit(value), 140)
    return () => clearTimeout(timer)
  }, [value])
  // Back/forward, or a link, changed the query: show it.
  useEffect(() => {
    if (q !== committed.current) {
      committed.current = q
      setValue(q)
    }
  }, [q])
  useEffect(() => {
    searchField.current = input.current
    return () => {
      if (searchField.current === input.current) searchField.current = null
    }
  }, [])
  useHotkey('Enter', () => commit(value), { target: input })
  useHotkey(
    'Escape',
    () => {
      if (value) {
        setValue('')
        commit('')
      } else input.current?.blur()
    },
    { target: input },
  )
  useHotkey('ArrowDown', onLeave, { target: input })
  const insert = (tip: string) => {
    const token = tip.startsWith('"') ? '""' : tip.replace(/\d.*$/, '')
    const next = (value ? value.trimEnd() + ' ' : '') + token
    setValue(next)
    requestAnimationFrame(() => {
      const el = input.current
      if (!el) return
      el.focus()
      const at = token === '""' ? next.length - 1 : next.length
      el.setSelectionRange(at, at)
    })
  }
  return (
    <div className="searchWrap">
      <label
        className="search"
        data-loading={(loading && !!value) || undefined}
      >
        <Search size={17} />
        <Input
          ref={input}
          type="search"
          aria-label="Search messages"
          placeholder="Search mail"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          value={value}
          onValueChange={setValue}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        {value ? (
          <button
            type="button"
            className="clear"
            aria-label="Clear search"
            onClick={() => {
              setValue('')
              commit('')
              input.current?.focus()
            }}
          >
            <X size={15} />
          </button>
        ) : (
          <kbd className="searchKey" aria-hidden="true">
            /
          </kbd>
        )}
      </label>
      {focused && !value && (
        <div className="searchTips" role="note" aria-label="Search tips">
          {TIPS.map(([tip, label]) => (
            <button
              key={tip}
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insert(tip)}
            >
              <code>{tip}</code>
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Keyboard control of the list: J/K move (opening the next conversation when
 * one is already open), O opens, U goes back, N/P page, and E/S archive or
 * star the selected row.
 */
function useListShortcuts({
  folder,
  items,
  drafts,
  thread,
  page,
  more,
  list,
}: {
  folder: string
  items: Mail[]
  drafts: DraftSummary[]
  thread?: string
  page: number
  more: boolean
  list: React.RefObject<HTMLUListElement | null>
}) {
  const keys = useAppHotkeys()
  const navigate = useNavigate({ from: Route.fullPath })
  const router = useRouter()
  const [cursor, setCursor] = useState(-1)
  const count = folder === 'drafts' ? drafts.length : items.length
  const current = thread
    ? items.findIndex((m) => m.thread_id === thread)
    : Math.min(cursor, count - 1)
  const rowAt = (i: number) =>
    list.current?.querySelectorAll<HTMLElement>('[data-row]')[i]
  const focusRow = (i: number) => {
    const row = rowAt(i)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
    setCursor(i)
  }
  const openAt = (i: number) => {
    if (folder === 'drafts') return drafts[i] && openDraft(drafts[i].id)
    const m = items[i]
    if (m)
      void navigate({
        to: '/mail/$folder/$thread',
        params: { folder, thread: m.thread_id },
        search: (s) => s,
      })
  }
  const move = (step: 1 | -1) => {
    if (!count) return
    let i = current < 0 ? (step > 0 ? 0 : count - 1) : current + step
    // Several messages of one conversation can sit together; skip them.
    while (
      folder !== 'drafts' &&
      current >= 0 &&
      i >= 0 &&
      i < count &&
      items[i].thread_id === items[current].thread_id
    )
      i += step
    if (i < 0 || i >= count) return
    if (thread) openAt(i)
    focusRow(i)
  }
  const on = {
    next: useShortcutOn('list.next'),
    prev: useShortcutOn('list.prev'),
    open: useShortcutOn('list.open'),
    back: useShortcutOn('list.back'),
    older: useShortcutOn('list.olderPage'),
    newer: useShortcutOn('list.newerPage'),
    archive: useShortcutOn('mail.archive'),
    star: useShortcutOn('mail.star'),
  }
  useHotkey(keys['list.next'], () => move(1), { enabled: on.next })
  useHotkey(keys['list.prev'], () => move(-1), { enabled: on.prev })
  useHotkey(keys['list.open'], () => openAt(current), {
    enabled: on.open && current >= 0,
  })
  useHotkey(
    keys['list.back'],
    () => {
      const at = current
      void navigate({
        to: '/mail/$folder',
        params: { folder },
        search: (s) => s,
      }).then(() => requestAnimationFrame(() => focusRow(Math.max(at, 0))))
    },
    { enabled: on.back && !!thread },
  )
  useHotkey(
    keys['list.olderPage'],
    () => void navigate({ search: (s) => ({ ...s, page: page + 1 }) }),
    { enabled: on.older && more },
  )
  useHotkey(
    keys['list.newerPage'],
    () =>
      void navigate({ search: (s) => ({ ...s, page: page - 1 || undefined }) }),
    { enabled: on.newer && page > 0 },
  )
  // On the list itself (no conversation open), act on the selected row.
  const selected = !thread && current >= 0 ? items[current] : undefined
  const act = async (run: () => Promise<unknown>, message: string) => {
    try {
      await run()
      await router.invalidate()
      toast(message)
      requestAnimationFrame(() => focusRow(Math.min(current, count - 2)))
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    }
  }
  useHotkey(
    keys['mail.archive'],
    () => {
      if (!selected) return
      const target = selected.folder === 'archive' ? 'inbox' : 'archive'
      void act(
        () => flag(selected.id, 'folder', target),
        target === 'archive' ? 'Archived' : 'Moved to Inbox',
      )
    },
    {
      enabled:
        on.archive &&
        !!selected &&
        ['inbox', 'archive'].includes(selected.folder),
    },
  )
  useHotkey(
    keys['mail.star'],
    () => {
      if (!selected) return
      void act(
        () => flag(selected.id, 'starred', selected.starred ? 0 : 1),
        selected.starred ? 'Star removed' : 'Starred',
      )
    },
    { enabled: on.star && !!selected },
  )
  return {
    cursor: current,
    setCursor,
    enter: () => focusRow(current >= 0 ? current : 0),
  }
}

function MailList() {
  const { folder } = Route.useParams()
  const search = Route.useSearch()
  const { items, more, drafts, folder: searched } = Route.useLoaderData()
  const { session } = Route.useRouteContext()
  const { thread } = useParams({ strict: false })
  const page = search.page ?? 0
  const name = folders.find((f) => f.key === folder)?.name ?? 'Mail'
  const unread = items.filter((m) => m.unread).length
  const manyAddresses = session.addresses.length > 1
  const list = useRef<HTMLUListElement>(null)
  const nav = useListShortcuts({
    folder,
    items,
    drafts,
    thread,
    page,
    more,
    list,
  })
  const everywhere = searched === 'all'
  const navigate = useNavigate({ from: Route.fullPath })
  return (
    <div className="mailView">
      <section className="listPane" aria-label={name}>
        <header className="paneHeader">
          <div className="paneTitle">
            <h1>{name}</h1>
            {folder === 'inbox' && unread > 0 && (
              <span className="pill">{unread} new</span>
            )}
          </div>
          <ScopeMenu session={session} folder={folder} scope={search.in} />
          {folder !== 'drafts' && (
            <SearchBox
              key={folder + (search.in ?? '')}
              folder={folder}
              q={search.q ?? ''}
              onLeave={nav.enter}
            />
          )}
          {search.q && folder !== 'drafts' && (
            <p className="searchSummary" aria-live="polite">
              {items.length
                ? `${more ? `${items.length}+` : items.length} ${items.length === 1 ? 'result' : 'results'}`
                : 'No results'}
              {everywhere ? ' in all folders' : ` in ${name}`}
              {!everywhere && (
                <button
                  type="button"
                  onClick={() =>
                    void navigate({
                      search: (s) => ({
                        ...s,
                        q: (s.q ?? '') + ' in:all',
                        page: undefined,
                      }),
                    })
                  }
                >
                  Search all folders
                </button>
              )}
            </p>
          )}
        </header>
        {folder === 'quarantine' && (
          <p className="notice quarantineNotice">
            Apps like Scam Shield put risky mail here instead of your inbox.
            Open a message to release it. Quarantined mail is deleted after the
            number of days set on the Apps page.
          </p>
        )}
        {folder === 'drafts' ? (
          drafts.length ? (
            <ul className="messageList" ref={list}>
              {drafts.map((d, i) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className="row draftRow"
                    data-row=""
                    data-cursor={nav.cursor === i || undefined}
                    onFocus={() => nav.setCursor(i)}
                    onClick={() => openDraft(d.id)}
                  >
                    <span className="avatar draftAvatar">
                      <FilePenLine size={17} />
                    </span>
                    <span className="rowMain">
                      <span className="rowTop">
                        <b className="who">
                          {d.to ? 'To: ' + d.to : 'No recipients'}
                        </b>
                        <time dateTime={new Date(d.updatedAt).toISOString()}>
                          {shortDate(d.updatedAt)}
                        </time>
                      </span>
                      <span className="subjectLine">
                        <span className="subject">
                          {d.subject || '(No subject)'}
                        </span>
                        {manyAddresses && <span className="via">{d.from}</span>}
                      </span>
                      <span className="snippet">{d.snippet}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">
              <span className="emptyIcon">
                <FilePenLine size={28} />
              </span>
              <h2>No drafts</h2>
              <p>Messages you start but don’t send are saved here.</p>
            </div>
          )
        ) : items.length ? (
          <ul className="messageList" ref={list}>
            {items.map((m, i) => {
              const who = counterpart(m)
              const files = attachmentsOf(m).length
              const showVia =
                manyAddresses && !(search.in && !search.in.startsWith('@'))
              return (
                <li key={m.id}>
                  <Link
                    to="/mail/$folder/$thread"
                    params={{ folder, thread: m.thread_id }}
                    search={search}
                    className="row"
                    data-row=""
                    data-cursor={(!thread && nav.cursor === i) || undefined}
                    onFocus={() => nav.setCursor(i)}
                    data-unread={m.unread ? '' : undefined}
                    data-selected={thread === m.thread_id ? '' : undefined}
                  >
                    <span
                      className="avatar"
                      style={{ '--h': hue(who.email) } as React.CSSProperties}
                    >
                      {initials(who.name)}
                    </span>
                    <span className="rowMain">
                      <span className="rowTop">
                        <b className="who">
                          {folder === 'sent' || folder === 'outbox'
                            ? 'To: '
                            : ''}
                          {who.name}
                        </b>
                        <time dateTime={new Date(m.created_at).toISOString()}>
                          {shortDate(m.created_at)}
                        </time>
                      </span>
                      <span className="subjectLine">
                        <span className="subject">
                          {m.hit_subject?.includes('\u0002') ? (
                            <Marked text={m.hit_subject} />
                          ) : (
                            m.subject || '(No subject)'
                          )}
                        </span>
                        {everywhere && (
                          <span className="via folderTag">{m.folder}</span>
                        )}
                        {showVia && <span className="via">{m.address}</span>}
                        <LabelChips labels={m.labels ?? []} />
                      </span>
                      <span className="snippet">
                        {m.hit_body?.includes('\u0002') ? (
                          <Marked text={m.hit_body.replace(/\s+/g, ' ')} />
                        ) : (
                          m.body.replace(/\s+/g, ' ').trim()
                        )}
                      </span>
                    </span>
                    <span className="rowMeta">
                      {m.unread ? (
                        <span className="unreadDot" aria-label="Unread" />
                      ) : null}
                      {m.starred ? (
                        <Star
                          size={14}
                          className="starred"
                          aria-label="Starred"
                        />
                      ) : null}
                      {files > 0 && (
                        <Paperclip
                          size={14}
                          aria-label={files + ' attachments'}
                        />
                      )}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="empty">
            <span className="emptyIcon">
              <MailOpen size={28} />
            </span>
            <h2>
              {search.q
                ? 'No matching messages'
                : folder === 'inbox'
                  ? 'You’re all caught up'
                  : 'Nothing here yet'}
            </h2>
            <p>
              {search.q
                ? everywhere
                  ? 'Try fewer words, or check the spelling.'
                  : 'Try fewer words, or search all folders.'
                : folder === 'inbox' && !session.domains.length
                  ? 'Connect a domain to start receiving mail.'
                  : folder === 'inbox' && !session.addresses.length
                    ? 'Create your first address to start receiving mail.'
                    : 'New messages will show up here.'}
            </p>
            {folder === 'inbox' && !session.domains.length ? (
              <Link to="/settings/domains/new" className="button primary">
                Connect a domain <ChevronRight size={16} />
              </Link>
            ) : (
              folder === 'inbox' &&
              !session.addresses.length && (
                <Link
                  to="/settings/domains/$domain"
                  params={{ domain: session.domains[0].name }}
                  className="button"
                >
                  Create an address <ChevronRight size={16} />
                </Link>
              )
            )}
          </div>
        )}
        {(page > 0 || more) && (
          <footer className="pager">
            <Link
              className="button ghost"
              disabled={page === 0}
              to="."
              search={{ ...search, page: page - 1 || undefined }}
            >
              <ChevronLeft size={16} /> Newer
            </Link>
            <span>Page {page + 1}</span>
            <Link
              className="button ghost"
              disabled={!more}
              to="."
              search={{ ...search, page: page + 1 }}
            >
              Older <ChevronRight size={16} />
            </Link>
          </footer>
        )}
      </section>
      <section className="readerPane">
        {thread ? (
          <Outlet />
        ) : (
          <div className="readerEmpty">
            <LogoMark size={56} />
            <p>Select a conversation to read</p>
          </div>
        )}
      </section>
    </div>
  )
}

function ListSkeleton() {
  return (
    <div className="mailView">
      <section className="listPane" aria-busy="true">
        <header className="paneHeader">
          <div className="paneTitle">
            <span className="skeleton title" />
          </div>
        </header>
        <ul className="messageList">
          {['a', 'b', 'c', 'd', 'e', 'f'].map((k) => (
            <li key={k} className="row skeletonRow">
              <span className="avatar skeleton" />
              <span className="rowMain">
                <span className="skeleton line short" />
                <span className="skeleton line" />
                <span className="skeleton line long" />
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="readerPane" />
    </div>
  )
}
