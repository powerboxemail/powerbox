import { useRouter, Link } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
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
  Bell,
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
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { Draft, Session, Upload } from './model'
import { api, ApiError } from './mail-api'
import {
  arrivingDraft,
  closeDraft,
  draftStored,
  freshDraft,
  placementOf,
  popOut,
  quoteOf,
  setMinimized,
  signatureBlock,
  useOpenDrafts,
} from './ui/compose-store'
import { queueSend, takeFailure, takeReminder } from './ui/send-queue'
import { ScheduledPanel } from './ui/scheduled-panel'
import { cancelSchedule, isFlagged, scheduleSend } from './ui/scheduling'
import {
  askFollowUp,
  askSchedule,
  followUpChoices,
  sendLaterChoices,
  whenLabel,
} from './ui/mail-actions'
import clientEdition from '#edition/client'
import type { ComposeDraft } from './client-edition'
import { ownPart } from './own-part'
import { useComposeApps } from './ui/compose-apps'
import { cleanHtml, RichEditor, type EditorHandle } from './ui/editor'
import { canPreview, openPreview, type PreviewFile } from './ui/file-preview'
import { contactsChanged, useContacts } from './ui/contacts'
import { groupByDomain } from './ui/data'
import { RecipientInput } from './ui/recipient-input'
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
  const next = signatureBlock(signature)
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

type SaveState = 'new' | 'saved' | 'saving' | 'dirty' | 'conflict' | 'error'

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
  const [busy, setBusy] = useState<'' | 'send' | 'schedule' | 'discard'>('')
  const [failure] = useState(() => takeFailure(id))
  const [remindAt, setRemindAt] = useState<number | null>(() =>
    takeReminder(id),
  )
  const [error, setError] = useState(failure?.message ?? '')
  // What an app flagged, to do anyway: send now, or at a time.
  const [flagged, setFlagged] = useState<null | { at?: number }>(
    failure?.flagged ? {} : null,
  )
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [editorKey, setEditorKey] = useState(0)
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
  const html = useRef('')
  const editor = useRef<EditorHandle>(null)
  const version = useRef(0)
  const inline = useRef(new Set<string>())
  const saving = useRef<Promise<boolean> | null>(null)
  // A reply that opened ahead of the server's version of it; never rejects.
  const arrival = useRef<Promise<void> | null>(null)
  const dirty = useRef(false)
  const fieldsRef = useRef(fields)
  fieldsRef.current = fields

  const show = (d: Draft) => {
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
    inline.current = new Set(
      d.attachments
        .filter((a) => d.html.includes('/api/upload?id=' + a.id))
        .map((a) => a.id),
    )
    dirty.current = false
    setState(d.version ? 'saved' : 'new')
    setEditorKey((k) => k + 1)
  }
  /**
   * Takes in the server's version of a reply that opened ahead of it, around
   * what was written meanwhile: the quote goes below, and fields you changed
   * stay as you left them.
   */
  const receive = (d: Draft, opened: Draft) => {
    const next = { ...fieldsRef.current }
    for (const key of ['from', 'to', 'cc', 'bcc', 'subject'] as const)
      if (next[key] === opened[key]) next[key] = d[key]
    fieldsRef.current = next
    setFields(next)
    if (next.cc || next.bcc) setShowCopies(true)
    const quote = quoteOf(d.html)
    html.current += quote
    editor.current?.append(quote)
    setDraft(d)
    setAttachments(d.attachments)
    inline.current = new Set(
      d.attachments
        .filter((a) => quote.includes('/api/upload?id=' + a.id))
        .map((a) => a.id),
    )
    version.current = d.version
    setState(dirty.current ? 'dirty' : 'saved')
  }
  const toField = useRef<HTMLInputElement>(null)
  // Before the first paint, so a draft that's already here never flashes empty.
  useLayoutEffect(() => {
    const ready = freshDraft(id)
    if (ready) {
      show(ready)
      if (ready.version) return draftStored(id)
      let live = true
      arrival.current =
        arrivingDraft(id)?.then(
          (d) => {
            receive(d, ready)
            // Left meanwhile: it's kept for when the conversation reopens.
            if (!live) return
            draftStored(id)
            // The quote makes it taller: keep Send in view.
            if (embedded)
              requestAnimationFrame(() =>
                root.current?.scrollIntoView({
                  block: 'nearest',
                  behavior: 'smooth',
                }),
              )
          },
          // Whoever opened it says what went wrong. What was written stays,
          // and its first save creates the draft without the quote.
          () => {
            if (live && !dirty.current) closeDraft(id)
          },
        ) ?? null
      const frame = requestAnimationFrame(() => {
        if (!ready.to) toField.current?.focus()
        else
          root.current
            ?.querySelector<HTMLElement>('[contenteditable="true"]')
            ?.focus()
      })
      return () => {
        live = false
        cancelAnimationFrame(frame)
      }
    }
    let live = true
    api<Draft>('draft?id=' + id)
      .then((d) => {
        if (live) show(d)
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
    if (!dirty.current && !saving.current) return true
    await arrival.current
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
      version: version.current || null,
      ...(draft?.parent ? { parent: draft.parent } : {}),
      ...(draft?.forward ? { forward: draft.forward } : {}),
    })
      .then((r) => {
        version.current = r.version
        draftStored(id)
        setState(dirty.current ? 'dirty' : 'saved')
        return true
      })
      .catch(async (e) => {
        dirty.current = true
        // Scheduled from another window: show that rather than a conflict,
        // and keep what was typed here for Edit.
        if (e instanceof ApiError && e.status === 409) {
          const now = await api<Draft>('draft?id=' + id).catch(() => null)
          if (now?.scheduled) {
            setDraft(now)
            setState('conflict')
            return false
          }
          // Only this window knew the ID: its first save did arrive, and the
          // answer got lost. Carry on from there.
          if (now && !version.current) {
            version.current = now.version
            draftStored(id)
            setState('dirty')
            return false
          }
        }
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

  /** Saves too, but makes sure the server has the draft even if nothing was typed. */
  const store = () => {
    if (!version.current) dirty.current = true
    return save()
  }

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

  const contacts = useContacts()
  // The workspace's own addresses come last: mail between them is rarer.
  const people = useMemo(
    () => [
      ...contacts.map((c) => ({ value: c.email, note: c.name ?? undefined })),
      ...session.identities
        .filter((i) => i.address !== fields.from)
        .map((i) => ({ value: i.address, note: i.display_name ?? undefined })),
    ],
    [contacts, session.identities, fields.from],
  )

  // What an edition's tools see of this draft, and may change.
  const tools: ComposeDraft = {
    id,
    ...fields,
    parent: draft?.parent ?? draft?.forward ?? null,
    save: store,
    selection: () => editor.current?.selectedText() ?? '',
    insert: (text) => editor.current?.insertText(text),
    setSubject: (value) =>
      set('subject', value.replace(/[\r\n]/g, ' ').slice(0, 500)),
  }

  // The same draft for your own apps, as it's on screen.
  const apps = useComposeApps({
    on: session.apps && !draft?.scheduled,
    id,
    ...fields,
    parent: tools.parent,
    reply: !!draft?.parent,
    attachments: attachments
      .filter((a) => !inline.current.has(a.id))
      .map((a) => a.name),
    written: () => ownPart(html.current),
    hasText: () => hasContent(ownPart(html.current)),
    editor,
    setSubject: tools.setSubject,
    undo: () => {
      const before = { html: html.current, subject: fieldsRef.current.subject }
      return () => {
        html.current = before.html
        setEditorKey((k) => k + 1)
        set('subject', before.subject)
      }
    },
  })

  const files = attachments.filter(
    (a) => !html.current.includes('/api/upload?id=' + a.id),
  )
  const total = attachments.reduce((n, a) => n + a.size, 0)
  const attach = async (
    files: File[],
    asInline = false,
  ): Promise<(string | null)[]> => {
    // The draft must exist on the server before files can belong to it.
    if (!(await store())) return files.map(() => null)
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

  const locked = !!draft?.scheduled
  const refreshCounts = () =>
    api<Parameters<typeof setCounts>[0]>('counts').then(setCounts, () => {})
  const changed = () => {
    contactsChanged()
    void router.invalidate()
    void refreshCounts()
  }
  // What the server would refuse anyway is caught here, before the window
  // closes, instead of after the Undo send delay.
  const ready = async () => {
    if (uploading.length)
      throw new Error('Wait for attachments to finish uploading.')
    if (!fieldsRef.current.to.trim())
      throw new Error('Add at least one recipient.')
    if (!attachments.length && !hasContent(html.current))
      throw new Error('Write a message before sending.')
    if (!(await store())) throw new Error(error || 'Couldn’t save the draft.')
  }
  const send = async (force = false) => {
    if (busy) return
    setBusy('send')
    setError('')
    setFlagged(null)
    try {
      await ready()
      // The window closes now; the message goes after the Undo send delay
      // (see send-queue.ts), and comes back here if it can't be sent.
      const placement = placementOf(id)
      closeDraft(id)
      queueSend(placement, {
        force,
        remindAt,
        onSent: changed,
      })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  /** Schedules it for `at`, or asks when. */
  const sendLater = async (at?: number, force = false) => {
    if (busy) return
    setBusy('schedule')
    setError('')
    setFlagged(null)
    try {
      await ready()
      const when = at ?? (await askSchedule())
      if (!when) return
      try {
        await scheduleSend(placementOf(id), when, {
          version: version.current,
          force,
          changed,
        })
      } catch (e) {
        if (isFlagged(e)) setFlagged({ at: when })
        throw e
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  /* A scheduled message ------------------------------------------------ */
  const locally = async (action: () => Promise<unknown>) => {
    setBusy('schedule')
    setError('')
    setFlagged(null)
    try {
      await action()
    } catch (e) {
      setError((e as Error).message)
      await look()
    } finally {
      setBusy('')
    }
  }
  /** Shows the message as it is on the server now: sent, failed or waiting. */
  const look = async () => {
    try {
      const now = await api<Draft>('draft?id=' + id)
      setDraft(now)
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) return
      dirty.current = false
      closeDraft(id)
      toast('Message sent', { type: 'success' })
      changed()
    }
  }
  const edit = () =>
    locally(async () => {
      const now = await cancelSchedule(id)
      if (dirty.current) {
        // Typed here before it was scheduled elsewhere: that's kept.
        version.current = now.version
        setDraft(now)
        setState('dirty')
      } else show(now)
      changed()
    })
  const changeTime = (force = false, chosen?: number) =>
    locally(async () => {
      const at = chosen ?? (await askSchedule(draft?.scheduled?.at))
      if (!at) return
      try {
        await api('schedule', { id, at, force })
      } catch (e) {
        if (isFlagged(e)) setFlagged({ at })
        throw e
      }
      await look()
      toast('Scheduled for ' + whenLabel(at), { type: 'success' })
      changed()
    })
  const sendNow = () =>
    locally(async () => {
      await cancelSchedule(id)
      dirty.current = false
      const placement = placementOf(id)
      closeDraft(id)
      queueSend(placement, { onSent: changed })
      changed()
    })
  const discard = async () => {
    setBusy('discard')
    try {
      dirty.current = false
      // A draft still being made, or a first save on its way, would bring it back.
      await arrival.current
      await saving.current
      if (version.current) await api('draft/delete', { id })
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
    if (locked || (await save())) closeDraft(id)
    else
      toast('The draft couldn’t be saved. Copy your text before closing.', {
        type: 'error',
      })
    void router.invalidate()
  }
  const reload = async () => {
    show(await api<Draft>('draft?id=' + id))
    setError('')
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
    enabled: !!draft && !locked && !busy && !minimized,
  })
  const laterKeys = keys['compose.schedule'].hotkey
  useHotkey(keys['compose.schedule'], () => void sendLater(), {
    target: root,
    enabled: !!draft && !locked && !busy && !minimized,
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
    if (locked || (await save())) popOut(id)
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
          {locked || state === 'new'
            ? ''
            : state === 'saving'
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
      ) : locked ? (
        <ScheduledPanel
          draft={draft}
          unsaved={dirty.current}
          busy={!!busy}
          error={error}
          onEdit={() => void edit()}
          onSend={() => void sendNow()}
          onChangeTime={() => void changeTime()}
          onRefresh={() => void look()}
        >
          {draft.attachments.some(
            (a) => !draft.html.includes('/api/upload?id=' + a.id),
          ) && (
            <ul className="attachments" aria-label="Attachments">
              {draft.attachments
                .filter((a) => !draft.html.includes('/api/upload?id=' + a.id))
                .map((a) => (
                  <li key={a.id} className="chip">
                    <FileText size={15} />
                    <UploadLink file={a} all={files} />
                    <small>{size(a.size)}</small>
                  </li>
                ))}
            </ul>
          )}
          {flagged && (
            <Button
              className="small"
              disabled={!!busy}
              onClick={() => void changeTime(true, flagged.at)}
            >
              Schedule anyway
            </Button>
          )}
        </ScheduledPanel>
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
            <RecipientInput
              label="To"
              value={fields.to}
              onValueChange={(v) => set('to', v)}
              people={people}
              placeholder="name@example.com, …"
              inputRef={toField}
            >
              {!showCopies && (
                <button
                  type="button"
                  className="linkButton"
                  onClick={() => setShowCopies(true)}
                >
                  Cc Bcc
                </button>
              )}
            </RecipientInput>
            {showCopies && (
              <>
                <RecipientInput
                  label="Cc"
                  value={fields.cc}
                  onValueChange={(v) => set('cc', v)}
                  people={people}
                />
                <RecipientInput
                  label="Bcc"
                  value={fields.bcc}
                  onValueChange={(v) => set('bcc', v)}
                  people={people}
                />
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
                    <UploadLink file={a} all={files} />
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
                  onClick={() =>
                    void (flagged.at ? sendLater(flagged.at, true) : send(true))
                  }
                  data-agent-confirm="Send this email despite your apps’ warning"
                >
                  {flagged.at ? 'Schedule anyway' : 'Send anyway'}
                </Button>
              )}
            </div>
          )}
          <div className="composeActions">
            {apps.panel}
            <div ref={setToolbarHost} className="toolbarHost" />
            <footer className="composeFoot">
              <div className="sendSplit" role="group" aria-label="Send">
                <Button
                  type="submit"
                  className="primary"
                  data-agent-confirm="Send this email"
                  title={sendKeys ? `Send (${format(sendKeys)})` : 'Send'}
                  disabled={!!busy || !session.addresses.length}
                >
                  <Send size={16} />
                  <span>
                    {busy === 'send'
                      ? 'Sending…'
                      : busy === 'schedule'
                        ? 'Scheduling…'
                        : 'Send'}
                  </span>
                </Button>
                <Menu
                  onAction={(value) =>
                    void sendLater(value === 'pick' ? undefined : Number(value))
                  }
                >
                  <MenuTrigger
                    className="button primary sendMore"
                    aria-label="Send later"
                    title={
                      laterKeys
                        ? `Send later (${format(laterKeys)})`
                        : 'Send later'
                    }
                    disabled={!!busy || !session.addresses.length}
                  >
                    <ChevronUp size={16} />
                  </MenuTrigger>
                  <MenuContent className="menu" align="start">
                    <MenuGroup>
                      <MenuGroupLabel className="menuLabel">
                        Send later
                      </MenuGroupLabel>
                      {sendLaterChoices().map((c) => (
                        <MenuItem key={c.label} value={String(c.at)}>
                          <span className="menuText">{c.label}</span>
                          <small className="menuHint">{whenLabel(c.at)}</small>
                        </MenuItem>
                      ))}
                    </MenuGroup>
                    <MenuSeparator />
                    <MenuItem value="pick">
                      <span className="menuText">Pick date & time…</span>
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </div>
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
              <Menu
                onAction={async (value) => {
                  if (value === 'clear') {
                    setRemindAt(null)
                    return
                  }
                  const when =
                    value === 'pick'
                      ? await askFollowUp(remindAt ?? undefined)
                      : Number(value)
                  if (when) setRemindAt(when)
                }}
              >
                <MenuTrigger
                  className={
                    remindAt
                      ? 'button ghost small remindTrigger'
                      : 'button ghost icon remindTrigger'
                  }
                  data-active={remindAt ? 'true' : undefined}
                  aria-label={
                    remindAt
                      ? 'Remind if no reply: ' + whenLabel(remindAt)
                      : 'Remind if no reply'
                  }
                  title={
                    remindAt
                      ? 'Remind me if no reply by ' + whenLabel(remindAt)
                      : 'Remind me if no reply'
                  }
                  disabled={!!busy}
                >
                  <Bell size={remindAt ? 15 : 18} />
                  {remindAt && (
                    <span className="remindLabel">
                      If no reply · {whenLabel(remindAt)}
                    </span>
                  )}
                </MenuTrigger>
                <MenuContent className="menu" align="start">
                  <MenuGroup>
                    <MenuGroupLabel className="menuLabel">
                      Remind me if no reply
                    </MenuGroupLabel>
                    {followUpChoices().map((c) => (
                      <MenuItem key={c.label} value={String(c.until)}>
                        <span className="menuText">{c.label}</span>
                        <small className="menuHint">
                          {whenLabel(c.until)}
                        </small>
                      </MenuItem>
                    ))}
                  </MenuGroup>
                  <MenuSeparator />
                  <MenuItem value="pick">
                    <span className="menuText">Pick date & time…</span>
                  </MenuItem>
                  {remindAt && (
                    <>
                      <MenuSeparator />
                      <MenuItem value="clear">
                        <span className="menuText">No reminder</span>
                      </MenuItem>
                    </>
                  )}
                </MenuContent>
              </Menu>
              {apps.button}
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

const uploaded = (a: Upload): PreviewFile => ({
  name: a.name,
  type: a.type,
  download: '/api/upload?id=' + a.id,
  view: '/api/upload?id=' + a.id + '&preview=1',
})

/** An attachment's name, which opens it here, or downloads it when it can't. */
function UploadLink({ file, all }: { file: Upload; all: Upload[] }) {
  return canPreview(file) ? (
    <button
      type="button"
      className="chipName"
      title={'Preview ' + file.name}
      onClick={() => openPreview(all.map(uploaded), uploaded(file))}
    >
      {file.name}
    </button>
  ) : (
    <a href={'/api/upload?id=' + file.id} download={file.name}>
      {file.name}
    </a>
  )
}

/** Cleans HTML for display outside the editor, e.g. signature previews. */
export const safeHtml = (html: string) => cleanHtml(html, false)
