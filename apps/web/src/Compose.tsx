import { useRouter, Link } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Maximize2,
  Minimize2,
  Paperclip,
  Send,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Draft, Session, Upload } from './model'
import { api, ApiError } from './mail-api'
import {
  closeDraft,
  placementOf,
  popOut,
  setMinimized,
  useOpenDrafts,
} from './ui/compose-store'
import { queueSend, takeFailure } from './ui/send-queue'
import clientEdition from '#edition/client'
import type { ComposeDraft } from './client-edition'
import { cleanHtml, RichEditor, type EditorHandle } from './ui/editor'
import { groupByDomain } from './ui/data'
import { setCounts } from './ui/counts'
import { toast } from './ui/toast'
import {
  useAppHotkeys,
  useFormatForDisplay,
  useHotkey,
} from '@tanstack/react-hotkeys'

const MAX_BYTES = 18 * 1024 * 1024

/** Whether a message body has text or an image, as the server checks before sending. */
function hasContent(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return !!doc.body.textContent?.trim() || !!doc.querySelector('img')
}
const AUTOSAVE_MS = 1200

const size = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1024 * 1024
      ? Math.round(n / 1024) + ' KB'
      : (n / 1024 / 1024).toFixed(1) + ' MB'

/** Uploads one file with progress (fetch can't report upload progress). */
function upload(draftId: string, file: File, progress: (p: number) => void) {
  return new Promise<Upload>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/upload')
    xhr.setRequestHeader(
      'Content-Type',
      file.type || 'application/octet-stream',
    )
    xhr.setRequestHeader('x-draft-id', draftId)
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name))
    xhr.upload.onprogress = (e) =>
      e.lengthComputable && progress(e.loaded / e.total)
    xhr.onload = () => {
      let data: { error?: string } & Partial<Upload> = {}
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        // handled below
      }
      if (xhr.status === 200 && data.id) resolve(data as Upload)
      else reject(new Error(data.error || 'Upload failed.'))
    }
    xhr.onerror = () =>
      reject(new Error('Upload failed. Check your connection.'))
    xhr.send(file)
  })
}

/** Replaces the signature block when the sender changes. */
function swapSignature(html: string, signature: string | null | undefined) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const block = doc.querySelector('[data-signature]')
  const next = signature
    ? `<div data-signature="">-- <br>${signature}</div>`
    : ''
  if (block) {
    if (next) block.outerHTML = next
    else block.remove()
  } else if (next) {
    // Above the quoted original in a reply or forward, otherwise at the end.
    const anchor =
      doc.body.querySelector(':scope > .gmail_quote') ??
      doc.body.querySelector('blockquote')?.previousElementSibling
    const holder = doc.createElement('div')
    holder.innerHTML = next
    const node = holder.firstElementChild!
    if (anchor) anchor.parentNode!.insertBefore(node, anchor)
    else doc.body.appendChild(node)
  }
  return doc.body.innerHTML
}

type SaveState = 'saved' | 'saving' | 'dirty' | 'conflict' | 'error'

export function ComposeDock({ session }: { session: Session }) {
  const open = useOpenDrafts()
  const [narrow, setNarrow] = useState(
    () =>
      typeof matchMedia !== 'undefined' &&
      matchMedia('(max-width: 760px)').matches,
  )
  useEffect(() => {
    const query = matchMedia('(max-width: 760px)')
    const change = () => setNarrow(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  const dock = useRef<HTMLDivElement>(null)
  const any = open.length > 0
  // A phone's keyboard covers the bottom of the page without resizing it.
  // Fit the full-screen draft to the part that's still visible.
  useEffect(() => {
    const view = window.visualViewport
    const el = dock.current
    if (!narrow || !view || !el) return
    const fit = () => {
      el.style.setProperty('--view-top', view.offsetTop + 'px')
      el.style.setProperty('--view-height', view.height + 'px')
      el.toggleAttribute(
        'data-keyboard',
        window.innerHeight - view.height > 120,
      )
    }
    fit()
    view.addEventListener('resize', fit)
    view.addEventListener('scroll', fit)
    return () => {
      view.removeEventListener('resize', fit)
      view.removeEventListener('scroll', fit)
      el.style.removeProperty('--view-top')
      el.style.removeProperty('--view-height')
      el.removeAttribute('data-keyboard')
    }
  }, [narrow, any])
  if (!any) return null
  // On a phone one draft fills the screen; the others wait as chips.
  const front = narrow
    ? [...open].reverse().find((d) => !d.minimized)
    : undefined
  return (
    <div ref={dock} className="dock" data-narrow={narrow || undefined}>
      {open.map((d) => (
        <ComposeWindow
          key={d.id}
          id={d.id}
          minimized={narrow ? d.id !== front?.id : d.minimized}
          narrow={narrow}
          session={session}
        />
      ))}
    </div>
  )
}

/** A reply or forward written inside its conversation, with a way out to the dock. */
export function InlineCompose({
  id,
  session,
}: {
  id: string
  session: Session
}) {
  return <ComposeWindow id={id} minimized={false} session={session} embedded />
}

function ComposeWindow({
  id,
  minimized,
  narrow = false,
  session,
  embedded = false,
}: {
  id: string
  minimized: boolean
  /** Full screen on a phone: the formatting bar sits above Send. */
  narrow?: boolean
  session: Session
  /** Shown inside its conversation instead of the dock. */
  embedded?: boolean
}) {
  const router = useRouter()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [fields, setFields] = useState({
    from: '',
    to: '',
    cc: '',
    bcc: '',
    subject: '',
  })
  const [attachments, setAttachments] = useState<Upload[]>([])
  const [uploading, setUploading] = useState<
    { key: string; name: string; progress: number }[]
  >([])
  const [showCopies, setShowCopies] = useState(false)
  const [state, setState] = useState<SaveState>('saved')
  const [busy, setBusy] = useState<'' | 'send' | 'discard'>('')
  // A background send that failed reopens the draft with its reason.
  const [failure] = useState(() => takeFailure(id))
  const [error, setError] = useState(failure?.message ?? '')
  const [flagged, setFlagged] = useState(!!failure?.flagged)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [editorKey, setEditorKey] = useState(0)
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
  const html = useRef('')
  const editor = useRef<EditorHandle>(null)
  const version = useRef(0)
  const inline = useRef(new Set<string>())
  const saving = useRef<Promise<boolean> | null>(null)
  const dirty = useRef(false)
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields

  useEffect(() => {
    let live = true
    api<Draft>('draft?id=' + id)
      .then((d) => {
        if (!live) return
        setDraft(d)
        setFields({
          from: d.from,
          to: d.to,
          cc: d.cc,
          bcc: d.bcc,
          subject: d.subject,
        })
        setShowCopies(!!(d.cc || d.bcc))
        setAttachments(d.attachments)
        html.current = d.html
        version.current = d.version
        for (const a of d.attachments)
          if (d.html.includes('/api/upload?id=' + a.id))
            inline.current.add(a.id)
      })
      .catch((e) => {
        if (!live) return
        if (e instanceof ApiError && e.status === 404) {
          closeDraft(id)
          toast('That draft no longer exists.')
        } else setError((e as Error).message)
      })
    return () => {
      live = false
    }
  }, [id])

  /** Saves the latest content. Concurrent calls share one request, then re-save if more changed. */
  const save = useCallback(async (): Promise<boolean> => {
    if (saving.current) {
      await saving.current
      if (!dirty.current) return true
    }
    if (!dirty.current) return true
    dirty.current = false
    setState('saving')
    // Inline images removed from the text are deleted, not sent as attachments.
    for (const uploadId of [...inline.current])
      if (!html.current.includes('/api/upload?id=' + uploadId)) {
        inline.current.delete(uploadId)
        setAttachments((list) => list.filter((a) => a.id !== uploadId))
        void api('upload/delete', { id: uploadId }).catch(() => {})
      }
    const run = api<{ version: number }>('draft', {
      id,
      ...fieldsRef.current,
      html: html.current,
      version: version.current,
      ...(draft?.parent ? { parent: draft.parent } : {}),
      ...(draft?.forward ? { forward: draft.forward } : {}),
    })
      .then((r) => {
        version.current = r.version
        setState(dirty.current ? 'dirty' : 'saved')
        return true
      })
      .catch((e) => {
        dirty.current = true
        setState(
          e instanceof ApiError && e.status === 409 ? 'conflict' : 'error',
        )
        setError((e as Error).message)
        return false
      })
    saving.current = run
    const ok = await run
    saving.current = null
    return ok
  }, [id, draft?.parent, draft?.forward])

  const touch = () => {
    dirty.current = true
    setState('dirty')
    setError('')
  }
  useEffect(() => {
    if (state !== 'dirty') return
    const timer = setTimeout(() => void save(), AUTOSAVE_MS)
    return () => clearTimeout(timer)
  }, [state, fields, save])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const set = (key: keyof typeof fields, value: string) => {
    setFields((f) => ({ ...f, [key]: value }))
    touch()
    if (key === 'from') {
      const signature = session.identities.find(
        (i) => i.address === value,
      )?.signature
      html.current = swapSignature(html.current, signature)
      setEditorKey((k) => k + 1)
    }
  }

  // What an edition's tools see of this draft, and may change.
  const tools: ComposeDraft = {
    id,
    ...fields,
    parent: draft?.parent ?? draft?.forward ?? null,
    save,
    selection: () => editor.current?.selectedText() ?? '',
    insert: (text) => editor.current?.insertText(text),
    setSubject: (value) =>
      set('subject', value.replace(/[\r\n]/g, ' ').slice(0, 500)),
  }

  const total = attachments.reduce((n, a) => n + a.size, 0)
  const attach = async (
    files: File[],
    asInline = false,
  ): Promise<(string | null)[]> => {
    // The draft must exist on the server before files can belong to it.
    if (!(await save())) return files.map(() => null)
    let used = total
    return Promise.all(
      files.map(async (file) => {
        if (used + file.size > MAX_BYTES) {
          toast(
            `${file.name} is too large: attachments are limited to 18 MB per message.`,
            { type: 'error' },
          )
          return null
        }
        used += file.size
        const key = crypto.randomUUID()
        setUploading((u) => [...u, { key, name: file.name, progress: 0 }])
        try {
          const done = await upload(id, file, (p) =>
            setUploading((u) =>
              u.map((x) => (x.key === key ? { ...x, progress: p } : x)),
            ),
          )
          setAttachments((list) => [...list, done])
          if (asInline) inline.current.add(done.id)
          return done.id
        } catch (e) {
          toast((e as Error).message, { type: 'error' })
          return null
        } finally {
          setUploading((u) => u.filter((x) => x.key !== key))
        }
      }),
    )
  }
  const removeAttachment = async (a: Upload) => {
    setAttachments((list) => list.filter((x) => x.id !== a.id))
    await api('upload/delete', { id: a.id }).catch((e) =>
      toast((e as Error).message, { type: 'error' }),
    )
  }

  const refreshCounts = () =>
    api<Parameters<typeof setCounts>[0]>('counts').then(setCounts, () => {})
  const send = async (force = false) => {
    if (busy) return
    setBusy('send')
    setError('')
    setFlagged(false)
    try {
      if (uploading.length)
        throw new Error('Wait for attachments to finish uploading.')
      // What the server would refuse anyway is caught here, before the
      // window closes, instead of after the Undo send delay.
      if (!fieldsRef.current.to.trim())
        throw new Error('Add at least one recipient.')
      if (!attachments.length && !hasContent(html.current))
        throw new Error('Write a message before sending.')
      if (!(await save())) throw new Error(error || 'Couldn’t save the draft.')
      // The window closes now; the message goes after the Undo send delay
      // (see send-queue.ts), and comes back here if it can't be sent.
      const placement = placementOf(id)
      closeDraft(id)
      queueSend(placement, {
        force,
        onSent: () => {
          void router.invalidate()
          void refreshCounts()
        },
      })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const discard = async () => {
    setBusy('discard')
    try {
      dirty.current = false
      await api('draft/delete', { id })
      closeDraft(id)
      toast('Draft discarded')
      await router.invalidate()
      void refreshCounts()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const close = async () => {
    if (await save()) closeDraft(id)
    else
      toast('The draft couldn’t be saved. Copy your text before closing.', {
        type: 'error',
      })
    void router.invalidate()
  }
  const reload = async () => {
    const d = await api<Draft>('draft?id=' + id)
    setFields({
      from: d.from,
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      subject: d.subject,
    })
    setAttachments(d.attachments)
    html.current = d.html
    version.current = d.version
    dirty.current = false
    setState('saved')
    setError('')
    setEditorKey((k) => k + 1)
  }
  const keepMine = async () => {
    const d = await api<Draft>('draft?id=' + id)
    version.current = d.version
    dirty.current = true
    setError('')
    await save()
  }

  // Shortcuts act on the window that has focus, so several drafts can be open.
  const root = useRef<HTMLElement>(null)
  const keys = useAppHotkeys()
  const format = useFormatForDisplay()
  const sendKeys = keys['compose.send'].hotkey
  useHotkey(keys['compose.send'], () => void send(), {
    target: root,
    enabled: !!draft && !busy && !minimized,
  })
  useHotkey(keys['compose.close'], () => void close(), {
    target: root,
    enabled: !busy,
  })
  useHotkey(keys['compose.minimize'], () => setMinimized(id, !minimized), {
    target: root,
    enabled: !embedded,
  })
  // An embedded reply takes the cursor, so you can start typing.
  useEffect(() => {
    if (!embedded || !draft) return
    const frame = requestAnimationFrame(() => {
      root.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      root.current
        ?.querySelector<HTMLElement>('[contenteditable="true"]')
        ?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [embedded, !!draft])
  const leaveInline = async () => {
    if (await save()) popOut(id)
  }

  const title = embedded
    ? draft?.forward
      ? 'Forward'
      : draft?.parent
        ? 'Reply'
        : 'Draft'
    : fields.subject ||
      (draft?.parent ? 'Reply' : draft?.forward ? 'Forward' : 'New message')
  const sendingDomain = session.domains.find((d) =>
    fields.from.endsWith('@' + d.name),
  )

  if (minimized)
    return (
      <section
        ref={root}
        className="composeWindow"
        data-minimized
        aria-label={title}
      >
        <header className="composeBar" onClick={() => setMinimized(id, false)}>
          <h2>{title}</h2>
          <Button
            aria-label="Expand"
            className="ghost icon small"
            onClick={(e) => {
              e.stopPropagation()
              setMinimized(id, false)
            }}
          >
            <ChevronUp size={16} />
          </Button>
          <Button
            aria-label="Save and close"
            className="ghost icon small"
            onClick={(e) => {
              e.stopPropagation()
              void close()
            }}
          >
            <X size={16} />
          </Button>
        </header>
      </section>
    )

  return (
    <section
      ref={root}
      className={embedded ? 'composeWindow composeInline' : 'composeWindow'}
      data-expanded={(!embedded && expanded) || undefined}
      aria-label={title}
    >
      <header className="composeBar">
        <h2>{title}</h2>
        <span className="saveState" data-state={state} aria-live="polite">
          {state === 'saving'
            ? 'Saving…'
            : state === 'saved'
              ? 'Saved'
              : state === 'dirty'
                ? ''
                : state === 'conflict'
                  ? 'Changed elsewhere'
                  : 'Not saved'}
        </span>
        {embedded ? (
          <Button
            aria-label="Pop out"
            title="Pop out"
            className="ghost icon small"
            onClick={() => void leaveInline()}
          >
            <ExternalLink size={15} />
          </Button>
        ) : (
          <>
            <Button
              aria-label="Minimise"
              className="ghost icon small desktopOnly"
              onClick={() => setMinimized(id, true)}
            >
              <ChevronDown size={16} />
            </Button>
            <Button
              aria-label={expanded ? 'Exit full size' : 'Full size'}
              className="ghost icon small desktopOnly"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </Button>
          </>
        )}
        <Button
          aria-label="Save and close"
          className="ghost icon small"
          onClick={() => void close()}
        >
          <X size={16} />
        </Button>
      </header>
      {!draft ? (
        <div className="composeLoading" aria-busy="true">
          {error ? (
            <p className="error">{error}</p>
          ) : (
            <span className="skeleton line long" />
          )}
        </div>
      ) : (
        <form
          className="composeForm"
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <div className="composeFields">
            <label className="composeLine">
              <span>From</span>
              <select
                value={fields.from}
                required
                disabled={!!draft.parent}
                onChange={(e) => set('from', e.target.value)}
              >
                <option value="" disabled>
                  Select address
                </option>
                {groupByDomain(session)
                  .filter((g) => g.identities.length)
                  .map(({ domain, identities }) => (
                    <optgroup key={domain.name} label={domain.name}>
                      {identities.map((i) => (
                        <option key={i.address} value={i.address}>
                          {i.display_name
                            ? `${i.display_name} <${i.address}>`
                            : i.address}
                        </option>
                      ))}
                    </optgroup>
                  ))}
              </select>
            </label>
            <label className="composeLine">
              <span>To</span>
              <Input
                value={fields.to}
                onValueChange={(v) => set('to', v)}
                placeholder="name@example.com, …"
                autoComplete="email"
                spellCheck={false}
              />
              {!showCopies && (
                <button
                  type="button"
                  className="linkButton"
                  onClick={() => setShowCopies(true)}
                >
                  Cc Bcc
                </button>
              )}
            </label>
            {showCopies && (
              <>
                <label className="composeLine">
                  <span>Cc</span>
                  <Input
                    value={fields.cc}
                    onValueChange={(v) => set('cc', v)}
                    spellCheck={false}
                  />
                </label>
                <label className="composeLine">
                  <span>Bcc</span>
                  <Input
                    value={fields.bcc}
                    onValueChange={(v) => set('bcc', v)}
                    spellCheck={false}
                  />
                </label>
              </>
            )}
            {!(embedded && draft.parent) && (
              <label className="composeLine">
                <span>Subject</span>
                <Input
                  maxLength={500}
                  value={fields.subject}
                  onValueChange={(v) =>
                    set('subject', v.replace(/[\r\n]/g, ' '))
                  }
                />
              </label>
            )}
          </div>
          <RichEditor
            key={editorKey}
            initial={html.current}
            placeholder="Write your message…"
            onChange={(value) => {
              html.current = value
              touch()
            }}
            onImage={async (file) => {
              const [uploadId] = await attach([file], true)
              return uploadId ? '/api/upload?id=' + uploadId : null
            }}
            onFiles={(files) => void attach(files)}
            toolbarHost={narrow && !embedded ? toolbarHost : null}
            handle={editor}
          />
          {(attachments.some((a) => !inline.current.has(a.id)) ||
            uploading.length > 0) && (
            <ul className="attachments">
              {attachments
                .filter((a) => !inline.current.has(a.id))
                .map((a) => (
                  <li key={a.id} className="chip">
                    <FileText size={15} />
                    <a
                      href={'/api/upload?id=' + a.id}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {a.name}
                    </a>
                    <small>{size(a.size)}</small>
                    <button
                      type="button"
                      aria-label={'Remove ' + a.name}
                      onClick={() => void removeAttachment(a)}
                    >
                      <X size={14} />
                    </button>
                  </li>
                ))}
              {uploading.map((u) => (
                <li key={u.key} className="chip" data-uploading>
                  <Paperclip size={15} />
                  <span>{u.name}</span>
                  <progress
                    max={1}
                    value={u.progress}
                    aria-label={'Uploading ' + u.name}
                  />
                </li>
              ))}
            </ul>
          )}
          {state === 'conflict' && (
            <div className="notice warn">
              This draft was changed in another window.{' '}
              <button
                type="button"
                className="linkButton"
                onClick={() => void reload()}
              >
                Load that version
              </button>{' '}
              or{' '}
              <button
                type="button"
                className="linkButton"
                onClick={() => void keepMine()}
              >
                keep mine
              </button>
              .
            </div>
          )}
          {sendingDomain &&
            !sendingDomain.simulated &&
            sendingDomain.sending !== 'ready' && (
              <p className="notice warn">
                Sending isn’t verified for {sendingDomain.name} yet.{' '}
                <Link
                  to="/settings/domains/$domain"
                  params={{ domain: sendingDomain.name }}
                >
                  Finish setup
                </Link>
              </p>
            )}
          {!session.addresses.length && (
            <p className="notice">
              Connect a domain and create an address before sending.
            </p>
          )}
          {error && state !== 'conflict' && (
            <div className="error sendError" role="alert">
              <p>{error}</p>
              {flagged && (
                <Button
                  className="small"
                  disabled={!!busy}
                  onClick={() => void send(true)}
                  data-agent-confirm="Send this email despite your apps’ warning"
                >
                  Send anyway
                </Button>
              )}
            </div>
          )}
          <div className="composeActions">
            <div ref={setToolbarHost} className="toolbarHost" />
            <footer className="composeFoot">
              <Button
                type="submit"
                className="primary"
                data-agent-confirm="Send this email"
                title={sendKeys ? `Send (${format(sendKeys)})` : 'Send'}
                disabled={!!busy || !session.addresses.length}
              >
                <Send size={16} />
                <span>{busy === 'send' ? 'Sending…' : 'Send'}</span>
              </Button>
              <label
                className="button ghost icon"
                title="Attach files"
                aria-label="Attach files"
              >
                <Paperclip size={18} />
                <input
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])]
                    e.target.value = ''
                    void attach(files)
                  }}
                />
              </label>
              {clientEdition.ComposeTools && (
                <clientEdition.ComposeTools draft={tools} />
              )}
              <span className="grow" />
              {confirmDiscard ? (
                <span className="confirmInline">
                  Discard this draft?
                  <Button
                    className="ghost danger small"
                    disabled={!!busy}
                    onClick={() => void discard()}
                  >
                    Discard
                  </Button>
                  <Button
                    className="ghost small"
                    onClick={() => setConfirmDiscard(false)}
                  >
                    Keep
                  </Button>
                </span>
              ) : (
                <Button
                  className="ghost icon danger"
                  aria-label="Discard draft"
                  title="Discard draft"
                  disabled={!!busy}
                  onClick={() => setConfirmDiscard(true)}
                >
                  <Trash2 size={17} />
                </Button>
              )}
            </footer>
          </div>
        </form>
      )}
    </section>
  )
}

/** Cleans HTML for display outside the editor, e.g. signature previews. */
export const safeHtml = (html: string) => cleanHtml(html, false)
