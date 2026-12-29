import { Button } from '@ui-sdk/react/button'
import { usePreference } from '@ui-sdk/react/preferences'
import { EyeOff, ImageIcon, ShieldCheck } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Mail, RenderedMail } from '../model'
import { api } from '../mail-api'
import { remoteImages } from './preferences'
import { frameFonts } from './frame-fonts'
import {
  forgetRendered,
  loadRendered,
  renderedMail,
  renderKey,
  showsImages,
} from './rendered-mail'
import { toast } from './toast'
import { FOLD_BAR, FOLDED, foldQuote, foldStyles } from './quote-fold'
import { highlight, highlightStyles, searchPattern } from './search-highlight'
import {
  adaptDarkDocument,
  luminance,
  parseColor,
  rewriteColorSchemeMedia,
} from './dark-mail'

/**
 * Shows a message's sanitized HTML in a sandboxed iframe. The sandbox has no
 * allow-scripts, so nothing in the mail can run, whatever slipped past the
 * server's sanitizer. Its CSP allows only same-origin images (powerbox's
 * proxy and inline images), the app's own fonts and inline styles. Links open in a new tab.
 * allow-same-origin is only there so powerbox can size the frame and the
 * proxy request carries your session; without scripts it grants the mail
 * nothing.
 */
const CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; base-uri 'none'; form-action 'none'"

type Palette = {
  scheme: 'light' | 'dark'
  bg: string
  surface2: string
  text: string
  muted: string
  link: string
  border: string
  rule: string
  /** The CSS `font` of text that doesn't choose its own. */
  font: string
  /**
   * The @font-face rules that font needs. It slants by itself, so the browser
   * mustn't slant italics a second time.
   */
  faces: string
}

/** Mail shown in original light colours, or for printing. */
const PAPER: Palette = {
  scheme: 'light',
  bg: '#fff',
  surface2: '#f6f8fa',
  text: '#1f2328',
  muted: '#57606a',
  link: '#0b57d0',
  border: '#e5e7eb',
  rule: '#d0d7de',
  font: '15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Helvetica,Arial,sans-serif',
  faces: '',
}

/** The app's current colours, resolved to concrete values for the frame. */
function themePalette(host: HTMLElement): Palette {
  const doc = host.ownerDocument
  const view = doc.defaultView ?? window
  const probe = doc.createElement('span')
  probe.style.display = 'none'
  host.appendChild(probe)
  const read = (value: string, prop: 'color' | 'backgroundColor' = 'color') => {
    probe.style[prop] = value
    return view.getComputedStyle(probe)[prop]
  }
  probe.style.font = 'var(--mail-font)'
  const { fontSize, lineHeight, fontFamily } = view.getComputedStyle(probe)
  const palette: Palette = {
    font: `${fontSize || '15px'}/${lineHeight || 1.6} ${fontFamily || 'sans-serif'}`,
    faces: frameFonts(),
    bg: read('var(--surface)', 'backgroundColor'),
    surface2: read('var(--surface-2)', 'backgroundColor'),
    text: read('var(--text)'),
    muted: read('var(--text-2)'),
    link: read('var(--a-text)'),
    border: read('var(--border)'),
    rule: read('var(--border-strong)'),
    scheme: 'light',
  }
  probe.remove()
  const parsedBg = parseColor(palette.bg)
  if (parsedBg && parsedBg.a > 0) {
    palette.scheme = luminance(parsedBg) < 0.2 ? 'dark' : 'light'
  } else {
    const mode = doc.documentElement.getAttribute('data-color-scheme')
    palette.scheme =
      mode === 'dark' ||
      (mode !== 'light' &&
        view.matchMedia('(prefers-color-scheme: dark)').matches)
        ? 'dark'
        : 'light'
  }
  return palette
}

/** Re-renders when the app theme or the system colour scheme changes. */
function useThemeVersion() {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1)
    const media = matchMedia('(prefers-color-scheme: dark)')
    media.addEventListener('change', bump)
    const observer = new MutationObserver(bump)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        'data-theme',
        'data-color-scheme',
        'data-mode',
        'class',
        'style',
      ],
    })
    return () => {
      media.removeEventListener('change', bump)
      observer.disconnect()
    }
  }, [])
  return version
}

const frameDocument = (
  body: string,
  p: Palette,
  inset: boolean,
  open: boolean,
  darkAdapt: boolean,
) => {
  const html = rewriteColorSchemeMedia(
    // Reopened as it was when the frame is rebuilt (a theme change).
    open
      ? body.replace(`<details ${FOLD_BAR}=""`, `<details open ${FOLD_BAR}=""`)
      : body,
    p.scheme,
  )
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="${p.scheme}">
<base target="_blank">
<style>
${p.faces}
html{background:${p.bg};color-scheme:${p.scheme}}
body{display:flow-root;margin:0;padding:${inset ? '18px 20px' : '2px 0'};color:${p.text};font:${p.font}${p.faces && ';font-synthesis-style:none'};overflow-wrap:anywhere}
${darkAdapt ? 'html:not([data-pb-ready]) body{opacity:0;animation:pb-reveal 0s .25s forwards}@keyframes pb-reveal{to{opacity:1}}' : ''}
img{max-width:100%;height:auto}
table{max-width:100%}
pre{white-space:pre-wrap}
blockquote{margin:.4em 0 0 .2em;border-left:2px solid ${p.rule};padding-left:1ex;color:${p.muted}}
a{color:${p.link}}
::selection{background:${p.link};color:${p.bg}}
${foldStyles(p)}
${highlightStyles}
</style></head><body>${html}</body></html>`
}

/** How long to watch for a frame's document; it's parsed long before this. */
const PARSE_MS = 5000

/**
 * Calls `run` with the frame's document as soon as it's parsed, and with any
 * that replaces it. The frame's load event alone would be too late: it waits
 * for every image in the mail, and the text shouldn't.
 */
function onDocument(el: HTMLIFrameElement, run: (doc: Document) => void) {
  let last: Document | null = null
  let raf = 0
  const until = performance.now() + PARSE_MS
  const check = (loaded: boolean) => {
    const doc = el.contentDocument
    if (!doc || doc === last) return
    // Before the mail's own document there's an empty about:blank.
    if (!loaded && (doc.URL !== 'about:srcdoc' || doc.readyState === 'loading'))
      return
    last = doc
    run(doc)
  }
  const watch = () => {
    check(false)
    raf = performance.now() < until ? requestAnimationFrame(watch) : 0
  }
  const loaded = () => {
    cancelAnimationFrame(raf)
    check(true)
  }
  el.addEventListener('load', loaded)
  watch()
  return () => {
    el.removeEventListener('load', loaded)
    cancelAnimationFrame(raf)
  }
}

export function MessageFrame({
  message,
  find = '',
  paper = false,
  originalLight = false,
  onDarkAdaptable,
  onReady,
}: {
  message: Mail
  /** A search whose words to highlight. */
  find?: string
  /** Always the white page, as for printing. */
  paper?: boolean
  originalLight?: boolean
  onDarkAdaptable?: (adaptable: boolean) => void
  /** Called once the message has rendered, images included, and been sized. */
  onReady?: () => void
}) {
  const outgoing = message.folder === 'sent' || message.folder === 'outbox'
  const always = showsImages(usePreference(remoteImages).value, message.folder)
  const [asked, setAsked] = useState(false)
  const images = asked || always
  const key = renderKey(message.id, images)
  const [data, setData] = useState<RenderedMail | null>(
    () => renderedMail(key)?.data ?? null,
  )
  const [failed, setFailed] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const themeVersion = useThemeVersion()
  const [appPalette, setAppPalette] = useState<Palette | null>(null)
  const adaptive = !paper && !!data?.adaptive
  const canDarkAdapt =
    !paper && !!data && !adaptive && appPalette?.scheme === 'dark'
  const darkAdapt = canDarkAdapt && !originalLight
  const palette = appPalette
    ? adaptive || darkAdapt
      ? appPalette
      : PAPER
    : null
  // The quoted history at the end of a reply starts folded (not in print).
  const body = useMemo(() => {
    if (!data) return ''
    if (paper) return data.html
    try {
      return foldQuote(data.html, message.subject) ?? data.html
    } catch {
      return data.html
    }
  }, [data, paper, message.subject])
  const quoteOpen = useRef(false)
  // Built only when the message or colours change: a new srcDoc reloads the frame.
  const srcDoc = useMemo(
    () =>
      palette
        ? frameDocument(body, palette, !adaptive, quoteOpen.current, darkAdapt)
        : '',
    [body, palette, adaptive, darkAdapt],
  )
  useLayoutEffect(() => {
    if (host.current) setAppPalette(themePalette(host.current))
  }, [themeVersion, data])
  const notifyAdaptable = useRef(onDarkAdaptable)
  notifyAdaptable.current = onDarkAdaptable
  useEffect(() => {
    notifyAdaptable.current?.(canDarkAdapt)
  }, [canDarkAdapt])
  const ready = useRef(onReady)
  ready.current = onReady
  const announced = useRef(false)
  const announce = () => {
    if (announced.current) return
    announced.current = true
    ready.current?.()
  }

  useEffect(() => {
    let live = true
    setFailed(false)
    const kept = renderedMail(key)
    if (kept) {
      setData(kept.data)
      return
    }
    loadRendered(message.id, images)
      .then((d) => live && setData(d))
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [key])

  // Size the frame to its content, including images that load later. The
  // body is a block formatting context, so its box covers every margin;
  // documentElement.scrollHeight would never drop below the frame's height.
  useEffect(() => {
    const el = frame.current
    if (!el || !data || !palette) return
    let observer: ResizeObserver | null = null
    let frameDoc: Document | null = null
    // Keys pressed inside the frame never reach the app (the mail has no
    // scripts to pass them on), so forward them: J/K, E, R… keep working
    // after you click into a message.
    const forward = (e: KeyboardEvent) => {
      const copy = new KeyboardEvent(e.type, {
        key: e.key,
        code: e.code,
        location: e.location,
        repeat: e.repeat,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        bubbles: true,
        cancelable: true,
      })
      el.dispatchEvent(copy)
      if (copy.defaultPrevented) e.preventDefault()
    }
    const detach = () => {
      frameDoc?.removeEventListener('keydown', forward)
      frameDoc?.removeEventListener('keyup', forward)
    }
    const fit = (doc: Document) => {
      detach()
      frameDoc = doc
      doc.addEventListener('keydown', forward)
      doc.addEventListener('keyup', forward)
      const body = doc.body
      if (!body) return
      if (darkAdapt) adaptDarkDocument(doc, palette)
      const size = () => {
        // Opening or closing the quote resizes the body, so this sees it.
        const fold = body.querySelector<HTMLDetailsElement>(`[${FOLD_BAR}]`)
        if (fold) quoteOpen.current = fold.open
        const height = Math.min(
          Math.ceil(body.getBoundingClientRect().height),
          40000,
        )
        el.style.height = height + 'px'
        const entry = renderedMail(key)
        if (entry?.data === data) entry.height = height
      }
      size()
      observer?.disconnect()
      observer = new ResizeObserver(size)
      observer.observe(body)
      if (doc.readyState === 'complete') announce()
    }
    const unwatch = onDocument(el, fit)
    // After onDocument's own listener, so it's sized by then.
    el.addEventListener('load', announce)
    return () => {
      unwatch()
      el.removeEventListener('load', announce)
      detach()
      observer?.disconnect()
    }
  }, [data, palette, body, darkAdapt])

  // Highlights what the search found, again whenever the frame reloads. When
  // that's only in the quoted history, the quote opens to show it.
  useEffect(() => {
    const el = frame.current
    if (!el || !srcDoc) return
    const pattern = searchPattern(find)
    return onDocument(el, (doc) => {
      const found = highlight(doc, pattern, `style,[${FOLD_BAR}]`)
      const fold = doc.querySelector<HTMLDetailsElement>(`[${FOLD_BAR}]`)
      if (
        fold &&
        found.length &&
        found.every((r) =>
          r.startContainer.parentElement?.closest(`[${FOLDED}]`),
        )
      )
        fold.open = true
    })
  }, [srcDoc, find])

  const trust = async (trusted: boolean) => {
    try {
      await api('trust', { sender: message.sender, trusted })
      // Every cached message from this sender rendered under the old choice.
      forgetRendered()
      setAsked(trusted)
      setData(null)
      toast(
        trusted
          ? `Images from ${message.sender} will show automatically`
          : 'Images will be hidden again',
      )
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    }
  }

  useEffect(() => {
    if (failed) announce()
  }, [failed])
  if (failed) return <div className="messageText">{message.body}</div>
  return (
    <>
      {data &&
        !outgoing &&
        ((data.blocked > 0 && !data.remote) ||
          data.trackers > 0 ||
          (data.trusted && !always)) && (
          <div className="privacyBar">
            {data.blocked > 0 && !data.remote ? (
              <>
                <EyeOff size={15} />
                <span>Images are hidden to protect your privacy.</span>
                <Button className="ghost small" onClick={() => setAsked(true)}>
                  <ImageIcon size={14} /> Show images
                </Button>
                <Button
                  className="ghost small"
                  onClick={() => void trust(true)}
                >
                  Always from this sender
                </Button>
              </>
            ) : data.trusted && !always ? (
              <>
                <ImageIcon size={15} />
                <span>Images from this sender show automatically.</span>
                <Button
                  className="ghost small"
                  onClick={() => void trust(false)}
                >
                  Stop
                </Button>
              </>
            ) : null}
            {data.trackers > 0 && (
              <span
                className="trackerBadge"
                title="Invisible images used to tell the sender you opened this message"
              >
                <ShieldCheck size={14} />
                {data.trackers} {data.trackers === 1 ? 'tracker' : 'trackers'}{' '}
                blocked
              </span>
            )}
          </div>
        )}
      <div
        ref={host}
        className="mailFrame"
        data-adaptive={adaptive || undefined}
        data-dark={darkAdapt || undefined}
        aria-busy={!data}
      >
        {data && palette ? (
          <iframe
            ref={frame}
            title={'Message: ' + (message.subject || 'no subject')}
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            style={{ height: renderedMail(key)?.height }}
            srcDoc={srcDoc}
          />
        ) : (
          <div className="framePlaceholder">
            <span className="skeleton line long" />
            <span className="skeleton line" />
          </div>
        )}
      </div>
    </>
  )
}
