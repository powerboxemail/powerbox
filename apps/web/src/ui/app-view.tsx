import { useNavigate } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AppHome, CardAction } from '../apps-model'
import {
  ConfirmAction,
  messageRoute,
  readable,
  type RunAction,
} from './app-cards'
import {
  forwardKey,
  themePalette,
  themeValues,
  useThemeVersion,
} from './frame-theme'

/**
 * Shows what an app draws itself. The server cleaned it (server/apps/view.ts);
 * here it goes in a frame without allow-scripts, under a policy that loads
 * nothing, so it can only be looked at. allow-same-origin lets powerbox size
 * the frame and hear clicks in it. A click runs one of the app's own commands
 * or opens a message, and nothing else: apps still have no code on this page.
 */
const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'self' data:; base-uri 'none'; form-action 'none'"

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="referrer" content="no-referrer"><style></style></head><body></body></html>`

/** Taller than this is a mistake, like a row for every message. */
const TALLEST = 6000

/** The colours an app can use, by the names in GUIDE.md. */
const COLORS = {
  surface: 'surface',
  'surface-2': 'surface-2',
  border: 'border',
  'border-strong': 'border-strong',
  text: 'text',
  'text-2': 'text-2',
  'text-3': 'text-3',
  accent: 'a',
  'accent-text': 'a-text',
  'accent-soft': 'soft',
  'on-accent': 'on-a',
  hover: 'hover',
  ring: 'ring',
  success: 'success',
  danger: 'danger',
} as const

/** The app's fonts, declared again: a frame starts without them. */
let fontFaces: string | null = null
function fonts() {
  if (fontFaces !== null) return fontFaces
  const faces: string[] = []
  for (const sheet of document.styleSheets)
    try {
      for (const rule of sheet.cssRules)
        if (rule instanceof CSSFontFaceRule) faces.push(rule.cssText)
    } catch {
      // Someone else's stylesheet, from a browser extension say.
    }
  return (fontFaces = faces.join('\n'))
}

function styles(host: HTMLElement) {
  const { scheme } = themePalette(host)
  const values = themeValues(host, Object.values(COLORS))
  const font = getComputedStyle(host).fontFamily
  return `${fonts()}
:root{color-scheme:${scheme};${Object.entries(COLORS)
    .map(([name, from]) => `--${name}:${values[from]}`)
    .join(
      ';',
    )};--warning:light-dark(#8a4e00,#f5b84a);--radius:10px;--font:${font}}
*,::before,::after{box-sizing:border-box}
html{background:transparent;-webkit-text-size-adjust:100%}
body{display:flow-root;margin:0;padding:3px;color:var(--text);font:14px/1.45 var(--font);overflow-wrap:anywhere}
h1,h2,h3,h4,p,ul,ol,dl,dd,figure{margin:0}
h1,h2,h3,h4{font-size:1em;font-weight:650}
ul,ol{padding:0;list-style:none}
small{font-size:.85em;color:var(--text-3)}
table{border-collapse:collapse;width:100%}
th{font-weight:500;color:var(--text-3);text-align:start}
svg,img{display:block;max-width:100%}
svg text{fill:currentColor;font-family:var(--font)}
fieldset{margin:0;padding:0;border:0}
button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:.4em;min-height:32px;padding:.3em .75em;border:1px solid var(--border);border-radius:var(--radius);background:var(--surface);color:var(--text);font:inherit;font-size:.93em;font-weight:600;cursor:pointer}
button.primary{border-color:transparent;background:var(--accent);color:var(--on-accent)}
button.ghost{border-color:transparent;background:none}
button.danger{color:var(--danger)}
input,select,textarea{min-width:0;max-width:100%;font:inherit;color:var(--text)}
input:not([type=checkbox],[type=radio],[type=range],[type=color]),select,textarea{min-height:34px;padding:.35em .65em;border:1px solid var(--border-strong);border-radius:var(--radius);background:var(--surface)}
select{appearance:none;padding-inline-end:1.9em;background:var(--surface) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m2.5 4.5 3.5 3.5 3.5-3.5'/%3E%3C/svg%3E") no-repeat right .65em center;cursor:pointer}
input,progress,meter{accent-color:var(--accent)}
::placeholder{color:var(--text-3)}
summary{cursor:pointer}
[data-message]{cursor:pointer}
a[data-message]{color:var(--accent-text);text-decoration:underline;text-underline-offset:2px}
[data-gone]{cursor:default;text-decoration:none!important;color:inherit!important}
[data-command]:not(input,select,textarea){cursor:pointer}
.tag{display:inline-block;padding:.1em .5em;border-radius:7px;background:color-mix(in oklab,currentColor 11%,transparent);color:var(--text-2);font-size:.82em;font-weight:650;white-space:nowrap}
.tag[data-tone=success]{color:var(--success)}.tag[data-tone=warning]{color:var(--warning)}.tag[data-tone=danger]{color:var(--danger)}.tag[data-tone=info]{color:var(--accent-text)}
.muted{color:var(--text-3)}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
:focus-visible{outline:2px solid var(--ring);outline-offset:1px}
::selection{background:var(--accent);color:var(--on-accent)}
@media (hover:hover){button:hover{background:color-mix(in oklab,var(--text) 6%,var(--surface))}button.primary:hover{background:color-mix(in oklab,var(--accent) 88%,var(--text))}button.ghost:hover{background:var(--hover)}}
@media (pointer:coarse){button,select,input:not([type=checkbox],[type=radio]){min-height:44px}input,select,textarea{font-size:16px}}
[aria-busy=true]{opacity:.55;pointer-events:none}
@media (prefers-reduced-motion:reduce){*,::before,::after{animation:none!important;transition:none!important}}
`
}

/** Any field. Lists and text areas share what's used of it here. */
type Input = HTMLInputElement
const INPUTS = 'input,select,textarea'
const FOCUSABLE = `button,summary,[tabindex],${INPUTS}`
const isInput = (el: Element): el is Input => el.matches(INPUTS)
const inputType = (el: Input) =>
  el.localName === 'input' ? el.type : el.localName

/** What's in a field, or undefined for a choice that wasn't made. */
function valueOf(el: Input): string | number | boolean | undefined {
  const type = inputType(el)
  if (type === 'checkbox') return el.checked
  if (type === 'radio') return el.checked ? el.value : undefined
  if ((type === 'number' || type === 'range') && el.value)
    return Number(el.value)
  return el.value
}

/** The command an element runs, with its fields or its form's. */
function actionOf(el: HTMLElement, root: HTMLElement): CardAction {
  let args: CardAction['args'] = {}
  try {
    const own = JSON.parse(el.dataset.args || '{}')
    if (own && typeof own === 'object' && !Array.isArray(own)) args = own
  } catch {
    // Not JSON: the command runs without it.
  }
  const form = el.closest('form')
  const fields = isInput(el)
    ? [el]
    : form
      ? // Asked of the page, not the form: a field's name can hide the form's own methods.
        [...root.querySelectorAll<Input>(INPUTS)].filter(
          (f) => f.closest('form') === form,
        )
      : []
  const filled = fields.flatMap((f) => {
    const value = f.name || f === el ? valueOf(f) : undefined
    return value === undefined ? [] : [[f.name || 'value', value] as const]
  })
  return {
    label: readable(
      (
        el.getAttribute('aria-label') ||
        el.title ||
        (isInput(el) ? '' : el.textContent) ||
        'Change'
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60),
    ),
    command: el.dataset.command ?? '',
    args: { ...args, ...Object.fromEntries(filled) },
    confirm: el.dataset.confirm?.slice(0, 300),
    tone: el.classList.contains('danger') ? 'danger' : undefined,
  }
}

/**
 * The HTML as nodes, read in a document that loads nothing. The server took
 * these out already; a link could still open a connection, which the policy
 * doesn't cover, so none gets in here either.
 */
function parts(html: string) {
  const { body } = new DOMParser().parseFromString(
    '<!doctype html><body>' + html,
    'text/html',
  )
  for (const el of body.querySelectorAll(
    'link,meta,base,script,iframe,frame,object,embed,portal',
  ))
    el.remove()
  return [...body.childNodes]
}

/** Tells an element apart, to find it again after the app drew everything anew. */
const nameOf = (el: Element) =>
  el.id ||
  [
    el.localName,
    el.getAttribute('name'),
    el.getAttribute('data-command'),
    el.getAttribute('data-args'),
    el.getAttribute('data-message'),
  ].join('|')

/**
 * Puts new HTML in the frame without a flash. Focus stays where it was, open
 * details stay open, and so does what someone is typing, unless they just
 * sent it (`sent`).
 */
function draw(
  doc: Document,
  html: string,
  links: AppHome['links'] | undefined,
  sent: boolean,
) {
  const { body } = doc
  const active = doc.activeElement
  const before = [...body.querySelectorAll(FOCUSABLE)]
  const focused =
    active && active !== body
      ? { name: nameOf(active), at: before.indexOf(active) }
      : null
  const open = [...body.querySelectorAll('details')].map((d) => d.open)
  const typed = new Map<string, string>()
  if (!sent)
    for (const el of body.querySelectorAll<HTMLInputElement>('input,textarea'))
      if (el.value !== el.defaultValue) typed.set(nameOf(el), el.value)
  body.replaceChildren(...parts(html))
  const details = [...body.querySelectorAll('details')]
  if (!sent && details.length === open.length)
    details.forEach((d, i) => (d.open = open[i]))
  for (const el of body.querySelectorAll<HTMLInputElement>('input,textarea')) {
    const value = typed.get(nameOf(el))
    if (value !== undefined) el.value = value
  }
  // Dates read the owner's way, as they do in the other cards.
  for (const el of body.querySelectorAll('time'))
    if (!el.childElementCount) el.textContent = readable(el.textContent ?? '')
  // A message that's gone, or that the app may not see, has nowhere to lead.
  for (const el of body.querySelectorAll<HTMLElement>('[data-message]'))
    if (!links?.[el.dataset.message ?? '']) {
      el.dataset.gone = ''
      if (!el.dataset.command) {
        el.removeAttribute('tabindex')
        el.removeAttribute('role')
      }
    }
  if (focused) {
    const after = [...body.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const same =
      after.find((el) => nameOf(el) === focused.name) ??
      after[Math.min(focused.at, after.length - 1)]
    same?.focus({ preventScroll: true })
  }
}

export function AppView({
  html,
  title,
  links,
  onRun,
}: {
  html: string
  /** What screen readers call it. */
  title: string
  links?: AppHome['links']
  onRun?: RunAction
}) {
  const host = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  // The frame loads again when it's moved in the page, as when Home is arranged.
  const [loads, setLoads] = useState(0)
  const [asking, setAsking] = useState<{
    action: CardAction
    el: HTMLElement
  } | null>(null)
  const sent = useRef(false)
  const theme = useThemeVersion()
  const navigate = useNavigate()

  const run = async (action: CardAction, el: HTMLElement) => {
    if (!onRun) return
    el.setAttribute('aria-busy', 'true')
    sent.current = true
    await onRun(action).finally(() => {
      el.removeAttribute('aria-busy')
      // What it changed is drawn by now, or in the next frame.
      setTimeout(() => (sent.current = false), 100)
    })
  }
  const act = (el: HTMLElement) => {
    const body = frame.current?.contentDocument?.body
    if (!onRun || !body || el.getAttribute('aria-busy')) return
    const form = el.closest('form')
    if (form && !isInput(el))
      for (const f of body.querySelectorAll<Input>(INPUTS))
        if (f.closest('form') === form && !f.reportValidity()) return
    const action = actionOf(el, body)
    if (action.confirm) setAsking({ action, el })
    else void run(action, el)
  }
  const now = useRef({ act, links, navigate })
  now.current = { act, links, navigate }

  useLayoutEffect(() => {
    const doc = frame.current?.contentDocument
    const style = doc?.head?.querySelector('style')
    if (loads && style && host.current) style.textContent = styles(host.current)
  }, [loads, theme])

  useLayoutEffect(() => {
    const doc = frame.current?.contentDocument
    if (loads && doc?.body) draw(doc, html, links, sent.current)
  }, [loads, html, links])

  useEffect(() => {
    const el = frame.current
    const doc = el?.contentDocument
    if (!loads || !el || !doc?.body) return
    const { body } = doc
    const size = () => {
      el.style.height =
        Math.min(Math.ceil(body.getBoundingClientRect().height), TALLEST) + 'px'
    }
    size()
    const observer = new ResizeObserver(size)
    observer.observe(body)
    const find = (target: EventTarget | null, what: string) =>
      (target as Element | null)?.closest?.<HTMLElement>(what) ?? null
    /** Runs or opens what was chosen. False when it was nothing of the kind. */
    const choose = (target: EventTarget | null) => {
      const hit = find(target, '[data-command],[data-message]')
      // Fields run their command once they've changed.
      if (!hit || isInput(hit)) return false
      // A field or button inside something that works itself does its own thing.
      const inner = find(target, `${INPUTS},button,summary,label`)
      if (inner && inner !== hit && hit.contains(inner)) return false
      if (hit.dataset.command) now.current.act(hit)
      else {
        const link = now.current.links?.[hit.dataset.message ?? '']
        if (link)
          void now.current.navigate({
            to: '/mail/$folder/$thread',
            params: messageRoute(link),
          })
      }
      return true
    }
    const click = (e: Event) => void choose(e.target)
    const change = (e: Event) => {
      const field = find(e.target, INPUTS)
      if (field?.dataset.command) now.current.act(field)
    }
    const keydown = (e: KeyboardEvent) => {
      const field = find(e.target, INPUTS)
      if (field) {
        // Enter in a form's field presses its button, as forms do.
        if (e.key === 'Enter' && field.localName === 'input') {
          e.preventDefault()
          const form = field.closest('form')
          const button = [
            ...body.querySelectorAll<HTMLElement>('button[data-command]'),
          ].find((b) => form && b.closest('form') === form)
          if (button) now.current.act(button)
          else if (field.dataset.command) field.blur()
        } else if (e.key === 'Escape') forwardKey(e, el)
        return
      }
      if (
        (e.key === 'Enter' || e.key === ' ') &&
        find(e.target, 'button,summary,[tabindex]')
      ) {
        if (!find(e.target, 'button,summary') && choose(e.target))
          e.preventDefault()
        return
      }
      forwardKey(e, el)
    }
    const keyup = (e: KeyboardEvent) => {
      if (!find(e.target, INPUTS)) forwardKey(e, el)
    }
    doc.addEventListener('click', click)
    doc.addEventListener('change', change)
    doc.addEventListener('keydown', keydown)
    doc.addEventListener('keyup', keyup)
    return () => {
      observer.disconnect()
      doc.removeEventListener('click', click)
      doc.removeEventListener('change', change)
      doc.removeEventListener('keydown', keydown)
      doc.removeEventListener('keyup', keyup)
    }
  }, [loads])

  return (
    <div ref={host} className="appView">
      <iframe
        ref={frame}
        title={readable(title)}
        sandbox="allow-same-origin"
        referrerPolicy="no-referrer"
        srcDoc={PAGE}
        onLoad={() => setLoads((n) => n + 1)}
      />
      {asking && (
        <ConfirmAction
          action={asking.action}
          open
          onClose={(yes) => {
            const { action, el } = asking
            setAsking(null)
            if (yes) void run(action, el)
            // A choice in a list goes back to what it was.
            else if (isInput(el)) undo(el)
          }}
        />
      )}
    </div>
  )
}

/** Puts a field back to how the app drew it. */
function undo(el: Input) {
  const type = inputType(el)
  if (type === 'select')
    for (const o of el.querySelectorAll('option'))
      o.selected = o.defaultSelected
  else if (type === 'checkbox' || type === 'radio')
    el.checked = el.defaultChecked
  else el.value = el.defaultValue
}
