import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import { Popover, PopoverContent, PopoverTitle } from '@ui-sdk/react/popover'
import {
  createToolbarController,
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
} from '@ui-sdk/react/toolbar'
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ALargeSmall,
  Baseline,
  Bold,
  Check,
  ChevronDown,
  ChevronRight,
  Code,
  Ellipsis,
  ExternalLink,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Palette,
  Pencil,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Subscript,
  Superscript,
  Table2,
  Underline,
  Undo2,
  Unlink,
} from 'lucide-react'
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import {
  useAppHotkeys,
  useFormatForDisplay,
  useHotkey,
} from '@tanstack/react-hotkeys'

import {
  CODE,
  COLOR_SENTINEL,
  editTable,
  FONT_SENTINEL,
  FONTS,
  hasMergedCells,
  nextCell,
  PRE,
  RULE,
  ruleTables,
  settleStyles,
  SIZES,
  tableHtml,
  typedList,
  typedUrl,
  type TableAction,
} from './editor-dom'
import { EmojiPicker, ImagePopover, TablePicker } from './editor-pickers'

/**
 * A rich-text editor on contenteditable. Every piece of HTML that enters the
 * page (the saved draft, a paste, a drop) passes through `cleanHtml` first, in
 * an inert document, so nothing in it can run. The server sanitizes again
 * before sending.
 */

const BLOCKS = new Set([
  'p',
  'div',
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'strike',
  'del',
  'a',
  'ul',
  'ol',
  'li',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'pre',
  'code',
  'span',
  'font',
  'sub',
  'sup',
  'hr',
  'img',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'caption',
  'center',
  'small',
  'big',
  'mark',
])
const DROP = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'template',
  'noscript',
  'video',
  'audio',
  'title',
  'head',
])
/** Inline styles kept from pasted content: formatting, not layout. */
const PASTE_STYLES = [
  'color',
  'background-color',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-decoration-line',
  'text-align',
]
const SAFE_URL = /^(?:https?:|mailto:|tel:)/i
const IMAGE_URL =
  /^(?:https:\/\/|\/api\/upload\?id=[0-9a-f-]{36}$|\/api\/image\?u=[^&\s]+&s=[\w-]+$|data:image\/(?:png|gif|jpe?g|webp);base64,)/i
/** Classes mail apps use to recognise quoted text, kept so they can fold it. */
const QUOTE_CLASS =
  /^\s*gmail_(?:quote|attr|quote_container)(?:\s+gmail_(?:quote|attr|quote_container))*\s*$/

/**
 * Black, white and greys. Pages set these as their default text and
 * background, and browsers copy them along with the text: kept, light grey
 * text copied from a dark page would be invisible on the recipient's white.
 */
function neutralColor(value: string) {
  const v = value.trim().toLowerCase()
  if (
    /^(?:black|white|gr[ae]y|silver|gainsboro|whitesmoke|(?:dim|dark|light|slate|lightslate|darkslate)gr[ae]y|currentcolor|windowtext|canvastext|canvas)$/.test(
      v,
    )
  )
    return true
  let r: number, g: number, b: number
  let a = 1
  const hex = /^#([0-9a-f]{3,8})$/.exec(v)
  if (hex) {
    let h = hex[1]
    if (h.length <= 4) h = [...h].map((c) => c + c).join('')
    ;[r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
    if (h.length === 8) a = parseInt(h.slice(6, 8), 16) / 255
  } else {
    const m = /^rgba?\(([^)]+)\)$/.exec(v)
    if (!m) return false
    const parts = m[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map((p) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p)))
    ;[r, g, b] = parts
    if (parts.length > 3) a = parts[3]
  }
  if (a < 0.1) return true
  return Math.max(r, g, b) - Math.min(r, g, b) < 24
}

export function cleanHtml(html: string, strict: boolean) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const walk = (node: Node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.remove()
        continue
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue
      const el = child as HTMLElement
      const tag = el.tagName.toLowerCase()
      if (DROP.has(tag) || /:/.test(tag)) {
        el.remove()
        continue
      }
      walk(el)
      if (
        (!BLOCKS.has(tag) &&
          (strict ||
            !/^(?:h[56]|section|article|header|footer|main|aside|figure|figcaption|label|abbr|cite|q|time|dl|dt|dd|col|colgroup)$/.test(
              tag,
            ))) ||
        // Google Docs wraps a whole copy in <b style="font-weight:normal">.
        (strict &&
          (tag === 'b' || tag === 'strong') &&
          /^(?:normal|[1-4]00)$/.test(el.style.fontWeight))
      ) {
        el.replaceWith(...el.childNodes)
        continue
      }
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase()
        const keep =
          (name === 'href' &&
            tag === 'a' &&
            SAFE_URL.test(attr.value.trim())) ||
          (name === 'src' &&
            tag === 'img' &&
            IMAGE_URL.test(attr.value.trim())) ||
          (name === 'alt' && tag === 'img') ||
          name === 'style' ||
          (name === 'data-signature' && !strict) ||
          (name === 'class' && !strict && QUOTE_CLASS.test(attr.value)) ||
          (!strict &&
            /^(?:align|valign|width|height|colspan|rowspan|bgcolor|color|border|cellpadding|cellspacing|dir)$/.test(
              name,
            ))
        if (!keep) el.removeAttribute(attr.name)
      }
      if (el.hasAttribute('style')) {
        const style = el.style
        if (strict) {
          const kept = PASTE_STYLES.map((p) => [p, style.getPropertyValue(p)])
            .filter(
              ([p, v]) =>
                v &&
                !/url\(|expression/i.test(v) &&
                !/^(?:transparent|initial|inherit|unset|normal|none|start|left|auto)$/i.test(
                  v,
                ) &&
                !(/color$/.test(p) && neutralColor(v)),
            )
            .map(([p, v]) => `${p}:${v}`)
            .join(';')
          if (kept) el.setAttribute('style', kept)
          else el.removeAttribute('style')
        } else if (
          /url\s*\(|expression|javascript:|behavior/i.test(
            el.getAttribute('style') ?? '',
          )
        )
          el.removeAttribute('style')
      }
      if (tag === 'a' && el.hasAttribute('href')) {
        el.setAttribute('target', '_blank')
        el.setAttribute('rel', 'noopener noreferrer')
      }
      if (tag === 'img' && !el.hasAttribute('src')) el.remove()
    }
  }
  walk(doc.body)
  return doc.body.innerHTML
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/**
 * Turns what someone typed into a link address, or null. Bare domains get
 * https://, bare email addresses get mailto:.
 */
export function normalizeUrl(input: string): string | null {
  const value = input.trim()
  if (!value || /\s/.test(value)) return null
  let url = value
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value))
    url = /^[^/@]+@[^/@]+\.[^/@]+$/.test(value)
      ? 'mailto:' + value
      : 'https://' + value.replace(/^\/+/, '')
  if (!SAFE_URL.test(url)) return null
  if (/^https?:/i.test(url)) {
    try {
      const parsed = new URL(url)
      if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')
        return null
    } catch {
      return null
    }
  }
  return url
}

/** A pasted string that is nothing but one web address. */
const PASTED_URL = /^https?:\/\/[^\s<>"]+$/i

const COLORS = [
  ['Default', ''],
  ['Gray', '#5f6368'],
  ['Red', '#c5221f'],
  ['Orange', '#e8710a'],
  ['Green', '#188038'],
  ['Teal', '#12828c'],
  ['Blue', '#1a73e8'],
  ['Purple', '#8430ce'],
]
const HIGHLIGHTS = [
  ['None', ''],
  ['Yellow', '#fff3a3'],
  ['Green', '#ccf2d4'],
  ['Blue', '#d2e3fc'],
  ['Pink', '#fad2e7'],
  ['Orange', '#ffe0b2'],
]
const toRgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`
}
const ALIGNMENTS = [
  ['left', 'Align left', AlignLeft, 'justifyLeft'],
  ['center', 'Align centre', AlignCenter, 'justifyCenter'],
  ['right', 'Align right', AlignRight, 'justifyRight'],
  ['justify', 'Justify', AlignJustify, 'justifyFull'],
] as const

/** What a line can be, by the tag that says so. */
const STYLES = [
  ['div', 'Normal'],
  ['h1', 'Heading 1'],
  ['h2', 'Heading 2'],
  ['h3', 'Heading 3'],
  ['blockquote', 'Quote'],
  ['pre', 'Code block'],
] as const
type Style = (typeof STYLES)[number][0]

type Format = {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  ul: boolean
  ol: boolean
  block: Style
  align: 'left' | 'center' | 'right' | 'justify'
  superscript: boolean
  subscript: boolean
  code: boolean
  /** The caret is in a table; 'merged' when it has merged cells. */
  table: '' | 'plain' | 'merged'
  font: string
  size: string
  /** The inline text colour at the caret, as rgb(), or '' for the default. */
  color: string
  highlight: string
}
const NO_FORMAT: Format = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  ul: false,
  ol: false,
  block: 'div',
  align: 'left',
  superscript: false,
  subscript: false,
  code: false,
  table: '',
  font: '',
  size: '',
  color: '',
  highlight: '',
}

type LinkUi = {
  mode: 'view' | 'edit'
  /** The link being shown or edited; null while inserting a new one. */
  link: HTMLAnchorElement | null
  /** Show a text field: inserting with nothing selected, or editing. */
  withText: boolean
}

const exec = (command: string, value?: string, css = false) => {
  try {
    document.execCommand('styleWithCSS', false, String(css))
    return document.execCommand(command, false, value)
  } catch {
    return false
  }
}
const queryState = (command: string) => {
  try {
    return document.queryCommandState(command)
  } catch {
    return false
  }
}
/**
 * Everything typed above the signature and the quoted message. It ends
 * inside the last line, so replacing it doesn't pull the signature up.
 */
export function ownRange(el: HTMLElement) {
  const range = document.createRange()
  let end = el.querySelector('[data-signature], .gmail_quote') as Node | null
  while (end && end.parentNode !== el) end = end.parentNode
  const last = end ? end.previousSibling : el.lastChild
  if (!last) {
    range.setStart(el, 0)
    range.collapse(true)
    return range
  }
  range.setStart(el, 0)
  if (last.nodeType === Node.TEXT_NODE || !last.hasChildNodes())
    range.setEndAfter(last)
  else range.setEnd(last, last.childNodes.length)
  return range
}
const isEmpty = (el: HTMLElement) =>
  !el.textContent?.trim() && !el.querySelector('img,hr,li,table,pre')
/** The nearest element around a node that matches, inside the editor. */
const around = <T extends Element>(
  root: HTMLElement,
  node: Node | null | undefined,
  selector: string,
) => {
  const at =
    node?.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node?.parentElement
  const found = at?.closest<T>(selector)
  return found && (found as Element) !== root && root.contains(found)
    ? found
    : null
}
const blankLine = () => {
  const line = document.createElement('div')
  line.appendChild(document.createElement('br'))
  return line
}
/** One of the editor's fonts, by its first name: browsers rewrite the rest. */
const fontKey = (value: string) =>
  value.split(',')[0]!.replace(/["']/g, '').trim().toLowerCase()

/** What the whole toolbar needs in one row, and each tool's part of it, in px. */
const FULL_BAR = 735
/** Tools that move to the More menu when there's no room, first to go first. */
const SHED = [
  ['align', 34],
  ['strike', 34],
  ['table', 34],
  ['highlight', 34],
  ['history', 81],
  ['font', 34],
  ['color', 34],
  ['lists', 81],
] as const
type Shed = (typeof SHED)[number][0]

/** The tools that don't fit a toolbar this wide. */
export function shedTools(width: number) {
  const out = new Set<Shed>()
  let need = FULL_BAR
  for (const [tool, size] of SHED) {
    if (need <= width) break
    out.add(tool)
    need -= size
  }
  return out
}

/** Touch screens and phones swipe through the whole row instead. */
const SWIPED = '(pointer: coarse), (max-width: 760px)'

type Props = {
  initial: string
  onChange: (html: string) => void
  /** Uploads an image and returns its URL for the editor, or null. */
  onImage?: (file: File) => Promise<string | null>
  /** Files that aren't inserted as images (attachments). */
  onFiles?: (files: File[]) => void
  placeholder?: string
  label?: string
  compact?: boolean
  /**
   * Renders the toolbar here instead of above the text, like beside the Send
   * button on a phone so it stays above the keyboard.
   */
  toolbarHost?: HTMLElement | null
  /** For changing the text from outside, like a composer's tools. */
  handle?: Ref<EditorHandle>
}

/** What the editor lets the page around it do to the text. */
export type EditorHandle = {
  /** Puts plain text where the cursor was, in place of any selection. */
  insertText(text: string): void
  /** The text selected in the editor, or ''. */
  selectedText(): string
  /** Adds HTML at the end, leaving what's there and the cursor alone. */
  append(html: string): void
  /** What's selected, to replace later with `replaceText`. Null when nothing is. */
  selection(): Range | null
  /**
   * Puts plain text in place of `range`, or of everything the writer typed:
   * the signature and what's quoted stay. The keyboard can undo it.
   */
  replaceText(text: string, range?: Range | null): void
}

export function RichEditor({
  initial,
  onChange,
  onImage,
  onFiles,
  placeholder,
  label = 'Message',
  compact,
  toolbarHost,
  handle,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const saved = useRef<Range | null>(null)
  const internalDrag = useRef(false)
  const plainPaste = useRef(0)
  const [format, setFormat] = useState<Format>(NO_FORMAT)
  const formatKey = useRef('')
  const [empty, setEmpty] = useState(!initial)
  const [linkUi, setLinkUi] = useState<LinkUi | null>(null)
  const linkUiRef = useRef(linkUi)
  linkUiRef.current = linkUi
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  // The size last chosen: text typed after choosing it needs it too.
  const size = useRef('')
  const colorInput = useRef<HTMLInputElement>(null)
  const colorCommand = useRef<'foreColor' | 'hiliteColor'>('foreColor')
  const [toolbar] = useState(createToolbarController)
  const frame = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const [width, setWidth] = useState(Infinity)
  const [tableOpen, setTableOpen] = useState(false)
  useLayoutEffect(() => {
    const el = frame.current!
    if (typeof ResizeObserver === 'undefined') return
    const measure = () =>
      setWidth(matchMedia(SWIPED).matches ? Infinity : el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const shed = shedTools(width)

  useEffect(() => {
    const el = ref.current!
    el.innerHTML = cleanHtml(initial, false)
    // That size stands for "the size just chosen" while editing.
    settleStyles(el, '48px')
    setEmpty(isEmpty(el))
    try {
      document.execCommand('defaultParagraphSeparator', false, 'div')
    } catch {
      // Not supported everywhere; the default is fine.
    }
    // Only on mount: the editor owns its content afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Reads the formatting at the caret for the toolbar. */
  const readFormat = () => {
    const el = ref.current
    const sel = document.getSelection()
    if (!el || !sel?.rangeCount || !el.contains(sel.anchorNode)) return
    saved.current = sel.getRangeAt(0).cloneRange()
    let node: Node | null = sel.anchorNode
    if (node && node.nodeType !== Node.ELEMENT_NODE) node = node.parentNode
    const at = node as HTMLElement | null
    const inside = (selector: string) => {
      const found = at?.closest(selector)
      return !!found && el.contains(found) && found !== el
    }
    let color = ''
    let highlight = ''
    let underline = false
    let align: Format['align'] = 'left'
    let font = ''
    let fontSize = ''
    for (let n = at; n && n !== el; n = n.parentElement) {
      // Not queryCommandState: it counts a link's own underline.
      if (
        n.tagName === 'U' ||
        /underline/.test(n.style.textDecoration || n.style.textDecorationLine)
      )
        underline = true
      if (!color)
        color =
          n.style.color ||
          (n.tagName === 'FONT' && n.getAttribute('color')) ||
          ''
      const bg = n.style.backgroundColor
      if (!highlight && bg && bg !== 'transparent') highlight = bg
      const ta = n.style.textAlign || n.getAttribute('align') || ''
      if (align === 'left' && /^(?:center|right|justify)$/.test(ta))
        align = ta as Format['align']
      if (!font) font = n.style.fontFamily || n.getAttribute('face') || ''
      if (!fontSize) fontSize = n.style.fontSize
    }
    if (color && color.startsWith('#')) color = toRgb(color)
    if (highlight && highlight.startsWith('#')) highlight = toRgb(highlight)
    const next: Format = {
      bold: queryState('bold'),
      italic: queryState('italic'),
      underline,
      strike: queryState('strikeThrough'),
      ul: inside('ul'),
      ol: inside('ol'),
      block: inside('pre')
        ? 'pre'
        : inside('h1')
          ? 'h1'
          : inside('h2')
            ? 'h2'
            : inside('h3')
              ? 'h3'
              : // Indenting makes a borderless blockquote.
                inside('blockquote:not([style*="border"])')
                ? 'blockquote'
                : 'div',
      align,
      superscript: queryState('superscript'),
      subscript: queryState('subscript'),
      code: inside('code'),
      table: inside('table')
        ? hasMergedCells(at!.closest('table')!)
          ? 'merged'
          : 'plain'
        : '',
      font: font && fontKey(font),
      size: fontSize,
      color,
      highlight,
    }
    const key = JSON.stringify(next)
    if (key !== formatKey.current) {
      formatKey.current = key
      setFormat(next)
    }
    // A collapsed caret in a link shows the link's address.
    const link = sel.isCollapsed
      ? (at?.closest('a[href]') as HTMLAnchorElement | null)
      : null
    const ui = linkUiRef.current
    if (link && el.contains(link)) {
      if (!ui || (ui.mode === 'view' && ui.link !== link))
        setLinkUi({ mode: 'view', link, withText: false })
    } else if (ui?.mode === 'view') setLinkUi(null)
  }

  useEffect(() => {
    document.addEventListener('selectionchange', readFormat)
    return () => document.removeEventListener('selectionchange', readFormat)
    // readFormat reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const changed = () => {
    const el = ref.current!
    // Enter at the end of a signature copies its marker; keep only the first.
    el.querySelectorAll('[data-signature]').forEach((n, i) => {
      if (i > 0) n.removeAttribute('data-signature')
    })
    settleStyles(el, size.current)
    setEmpty(isEmpty(el))
    onChange(el.innerHTML)
  }
  const restore = () => {
    const el = ref.current!
    el.focus({ preventScroll: true })
    const sel = document.getSelection()
    if (saved.current && sel && el.contains(saved.current.startContainer)) {
      sel.removeAllRanges()
      sel.addRange(saved.current)
    }
  }
  const run = (command: string, value?: string, css = false) => {
    restore()
    exec(command, value, css)
    changed()
    readFormat()
  }
  /** Removes an inline style from the selection, leaving the rest. */
  const unstyle = (command: 'foreColor' | 'hiliteColor' | 'fontName') =>
    run(command, command === 'fontName' ? FONT_SENTINEL : COLOR_SENTINEL, true)
  const setSize = (value: string) => {
    size.current = value
    run('fontSize', '7', true)
  }
  const caretIn = (node: Node, end = false) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    range.collapse(!end)
    const sel = document.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    saved.current = range.cloneRange()
  }
  /** Takes the line at the caret out of its list. */
  const leaveList = () => {
    const at = document.getSelection()?.anchorNode
    const list = around(ref.current!, at, 'ul,ol')
    if (list)
      exec(list.tagName === 'UL' ? 'insertUnorderedList' : 'insertOrderedList')
  }
  const setBlock = (style: Style) => {
    const el = ref.current!
    if (format.block === style) style = 'div'
    restore()
    // A heading or code inside a bullet comes out as a mess in mail apps.
    if (style !== 'div') leaveList()
    if (format.block === 'blockquote') {
      // Outdent lifts the block out of its quote in every browser.
      if (!exec('outdent')) exec('formatBlock', 'div')
    }
    if (style !== 'div' || format.block !== 'blockquote')
      exec('formatBlock', style)
    el.querySelectorAll('pre:not([style])').forEach((n) =>
      n.setAttribute('style', PRE),
    )
    // A code block's look doesn't belong on ordinary text.
    if (style !== 'pre')
      el.querySelectorAll<HTMLElement>(
        ':is(div,h1,h2,h3,blockquote,p)[style*="pre-wrap"]',
      ).forEach((n) => {
        if (n.getAttribute('style')!.includes('Courier'))
          n.removeAttribute('style')
      })
    changed()
    readFormat()
  }
  const toggleCode = () => {
    restore()
    const sel = document.getSelection()!
    const code = around<HTMLElement>(ref.current!, sel.anchorNode, 'code')
    if (code) {
      const range = document.createRange()
      range.selectNode(code)
      const inner = [...code.childNodes]
      code.replaceWith(...inner)
      if (inner.length) {
        range.setStartBefore(inner[0]!)
        range.setEndAfter(inner.at(-1)!)
      }
      sel.removeAllRanges()
      sel.addRange(range)
      changed()
      readFormat()
      return
    }
    const text = sel.toString()
    insertHtml(`<code style="${CODE}">${escape(text || 'code')}</code>&nbsp;`)
    // With nothing selected, the placeholder is ready to type over.
    if (!text) {
      const at = document.getSelection()?.anchorNode
      const codes = [...ref.current!.querySelectorAll('code')].filter(
        (c) =>
          c.textContent === 'code' &&
          at &&
          (c.contains(at) ||
            c.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING),
      )
      const made = codes.at(-1)
      if (made) {
        const range = document.createRange()
        range.selectNodeContents(made)
        const now = document.getSelection()!
        now.removeAllRanges()
        now.addRange(range)
      }
    }
  }
  const insertTable = (rows: number, columns: number, header: boolean) => {
    const el = ref.current!
    const before = new Set(el.querySelectorAll('table'))
    insertHtml(tableHtml(rows, columns, header))
    const made = [...el.querySelectorAll('table')].find((t) => !before.has(t))
    if (made?.rows[0]?.cells[0]) caretIn(made.rows[0].cells[0])
    readFormat()
  }
  const changeTable = (action: TableAction) => {
    const el = ref.current!
    restore()
    const cell = around<HTMLTableCellElement>(
      el,
      document.getSelection()?.anchorNode,
      'td,th',
    )
    if (!cell) return
    const table = cell.closest('table')!
    const after = table.nextSibling
    const to = editTable(cell, action)
    if (to) caretIn(to)
    else if (after?.isConnected) caretIn(after)
    else {
      caretIn(el.appendChild(blankLine()))
    }
    changed()
    readFormat()
  }
  const customColor = (command: 'foreColor' | 'hiliteColor') => {
    colorCommand.current = command
    colorInput.current?.click()
  }
  const clearFormatting = () => {
    restore()
    exec('removeFormat')
    if (/^h[123]$/.test(format.block)) exec('formatBlock', 'div')
    size.current = ''
    changed()
    readFormat()
  }
  /** Links an address, or starts a list, from what was just typed. */
  const autoFormat = (typed: string) => {
    const el = ref.current!
    const sel = document.getSelection()
    const node = sel?.anchorNode
    if (!sel?.isCollapsed || node?.nodeType !== Node.TEXT_NODE) return
    if (!el.contains(node) || around(el, node, 'a,pre,code')) return
    const before = (node.textContent ?? '').slice(0, sel.anchorOffset)
    const list = typed === ' ' && typedList(before.replace(/\u00a0/g, ' '))
    if (list && !node.previousSibling && !around(el, node, 'li,td,th')) {
      const range = document.createRange()
      range.setStart(node, 0)
      range.setEnd(node, sel.anchorOffset)
      sel.removeAllRanges()
      sel.addRange(range)
      exec('delete')
      exec(list)
      return
    }
    const url = typedUrl(before.replace(/[\s\u00a0]$/, ''))
    const href = url && normalizeUrl(url)
    if (!url || !href) return
    const start = before.lastIndexOf(url)
    const caret = sel.anchorOffset
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + url.length)
    const tail = caret - (start + url.length)
    sel.removeAllRanges()
    sel.addRange(range)
    exec('createLink', href)
    const link = around<HTMLAnchorElement>(
      el,
      document.getSelection()?.anchorNode,
      'a',
    )
    if (link) {
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
    }
    // Back to where they were typing, outside the link.
    const rest = link?.nextSibling
    const now = document.getSelection()!
    if (rest?.nodeType === Node.TEXT_NODE)
      now.collapse(rest, Math.min(tail, rest.textContent!.length))
    else now.collapseToEnd()
  }
  const insertHtml = (html: string) => {
    restore()
    exec('insertHTML', html)
    // Chrome copies the editor's own font size onto inserted elements. Drop
    // sizes that change nothing, so they don't end up in the sent mail.
    const el = ref.current!
    const size = getComputedStyle(el).fontSize
    el.querySelectorAll<HTMLElement>('[style*="font-size"]').forEach((n) => {
      const parent = n.parentElement
      if (
        parent &&
        getComputedStyle(n).fontSize === size &&
        getComputedStyle(parent).fontSize === size
      ) {
        n.style.removeProperty('font-size')
        if (!n.getAttribute('style')?.trim()) n.removeAttribute('style')
      }
    })
    changed()
    readFormat()
  }
  useImperativeHandle(handle, () => ({
    insertText: (text) =>
      insertHtml(
        text.replace(/\r\n?/g, '\n').split('\n').map(escape).join('<br>'),
      ),
    selectedText: () => {
      const range = saved.current
      return range && ref.current?.contains(range.commonAncestorContainer)
        ? range.toString()
        : ''
    },
    append: (html) => {
      const el = ref.current!
      const part = document.createElement('div')
      part.innerHTML = cleanHtml(html, false)
      settleStyles(part, '48px')
      for (const node of [...part.childNodes]) el.appendChild(node)
      setEmpty(isEmpty(el))
    },
    selection: () => {
      const range = saved.current
      return range &&
        !range.collapsed &&
        ref.current?.contains(range.commonAncestorContainer)
        ? range.cloneRange()
        : null
    },
    replaceText: (text, range) => {
      const el = ref.current!
      const lines = text.replace(/\r\n?/g, '\n').split('\n').map(escape)
      if (range && el.contains(range.commonAncestorContainer)) {
        saved.current = range
        insertHtml(lines.join('<br>'))
        return
      }
      const own = ownRange(el)
      saved.current = own
      // Whole lines in place of whole lines, as if they were typed.
      insertHtml(lines.map((line) => `<div>${line || '<br>'}</div>`).join(''))
    },
  }))

  const openLink = () => {
    restore()
    const sel = document.getSelection()
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null
    let node: Node | null = range?.commonAncestorContainer ?? null
    if (node && node.nodeType !== Node.ELEMENT_NODE) node = node.parentNode
    const link = (node as Element | null)?.closest(
      'a[href]',
    ) as HTMLAnchorElement | null
    const inEditor = link && ref.current!.contains(link) ? link : null
    setLinkUi({
      mode: 'edit',
      link: inEditor,
      withText: !!inEditor || !range || range.collapsed,
    })
  }
  const applyLink = (url: string, text: string) => {
    const ui = linkUi
    setLinkUi(null)
    restore()
    if (ui?.link && ref.current!.contains(ui.link)) {
      const a = ui.link
      a.href = url
      if (text && text !== a.textContent) a.textContent = text
      // Put the caret after the link, so typing doesn't extend it.
      const sel = document.getSelection()!
      const after = document.createRange()
      after.setStartAfter(a)
      sel.removeAllRanges()
      sel.addRange(after)
      changed()
    } else if (saved.current && !saved.current.collapsed) {
      exec('createLink', url)
      changed()
    } else
      insertHtml(
        `<a href="${escape(url)}">${escape(text || url.replace(/^mailto:/i, ''))}</a>`,
      )
    ref.current!.querySelectorAll('a').forEach((a) => {
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
    })
    changed()
  }
  const removeLink = () => {
    const a = linkUi?.link
    setLinkUi(null)
    if (!a || !ref.current!.contains(a)) return
    const el = ref.current!
    el.focus({ preventScroll: true })
    const sel = document.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(a)
    sel.removeAllRanges()
    sel.addRange(range)
    exec('unlink')
    sel.collapseToEnd()
    changed()
    readFormat()
  }

  const keys = useAppHotkeys()
  const shortcut = useFormatForDisplay()
  const hint = (name: string, id: keyof typeof keys) => {
    const hotkey = keys[id].hotkey
    return hotkey ? `${name} (${shortcut(hotkey)})` : name
  }
  // Always the same calls in the same order, so hooks stay stable.
  const editorHotkey = (id: keyof typeof keys, action: () => void) =>
    useHotkey(keys[id], action, { target: ref })
  editorHotkey('editor.bold', () => run('bold'))
  editorHotkey('editor.italic', () => run('italic'))
  editorHotkey('editor.underline', () => run('underline'))
  editorHotkey('editor.strike', () => run('strikeThrough'))
  editorHotkey('editor.link', openLink)
  editorHotkey('editor.numbered', () => run('insertOrderedList'))
  editorHotkey('editor.bulleted', () => run('insertUnorderedList'))
  editorHotkey('editor.quote', () => setBlock('blockquote'))
  editorHotkey('editor.indent', () => run('indent'))
  editorHotkey('editor.outdent', () => run('outdent'))
  editorHotkey('editor.superscript', () => run('superscript'))
  editorHotkey('editor.subscript', () => run('subscript'))
  editorHotkey('editor.clear', clearFormatting)

  const addFiles = async (files: File[]) => {
    const images = onImage
      ? files.filter((f) => /^image\/(?:png|gif|jpe?g|webp)$/.test(f.type))
      : []
    const rest = files.filter((f) => !images.includes(f))
    if (rest.length) onFiles?.(rest)
    for (const image of images) {
      const src = await onImage!(image)
      if (src)
        insertHtml(
          `<img src="${escape(src)}" alt="${escape(image.name)}" style="max-width:100%">`,
        )
    }
  }
  const pickImage = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/png,image/jpeg,image/gif,image/webp'
    input.multiple = true
    input.onchange = () => void addFiles([...(input.files ?? [])])
    input.click()
  }
  /** Moves the caret to where something was dropped. */
  const caretAt = (x: number, y: number) => {
    const doc = document as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null
    }
    let range: Range | null = null
    const pos = doc.caretPositionFromPoint?.(x, y)
    if (pos) {
      range = document.createRange()
      range.setStart(pos.offsetNode, pos.offset)
    } else range = document.caretRangeFromPoint?.(x, y) ?? null
    if (range && ref.current!.contains(range.startContainer)) {
      range.collapse(true)
      saved.current = range
    }
  }

  // Keep the selection in the text while pressing toolbar buttons.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault()
  const tool = (
    title: string,
    icon: ReactNode,
    action: () => void,
    pressed?: boolean,
  ) => (
    <ToolbarButton
      key={title}
      className="tool"
      title={title}
      aria-label={title.replace(/ \(.*\)$/, '')}
      aria-pressed={pressed}
      onMouseDown={keepFocus}
      onClick={action}
    >
      {icon}
    </ToolbarButton>
  )
  const choice = (
    name: string,
    selected: boolean,
    action: () => void,
    look?: React.CSSProperties,
  ) => (
    <MenuItem key={name} onSelect={action}>
      <span className="menuText" style={look}>
        {name}
      </span>
      {selected && <Check size={15} aria-label="Current" />}
    </MenuItem>
  )
  const swatchItems = (
    current: string,
    list: string[][],
    command: 'foreColor' | 'hiliteColor',
  ) => (
    <>
      {list.map(([name, value]) => {
        const highlight = command === 'hiliteColor'
        const selected = value ? toRgb(value) === current : !current
        return (
          <MenuItem
            key={name}
            onSelect={() =>
              value ? run(command, value, true) : unstyle(command)
            }
          >
            <span
              className="swatch"
              data-none={(!value && highlight) || undefined}
              style={{
                background: value || (highlight ? '' : 'var(--text)'),
              }}
            />
            <span className="menuText">{name}</span>
            {selected && <Check size={15} aria-label="Current" />}
          </MenuItem>
        )
      })}
      <MenuSeparator />
      <MenuItem onSelect={() => customColor(command)}>
        <Palette size={16} aria-hidden="true" />
        <span className="menuText">Other colour…</span>
      </MenuItem>
    </>
  )
  const swatches = (
    title: string,
    icon: ReactNode,
    current: string,
    items: ReactNode,
  ) => (
    <Menu key={title} presentation="auto">
      <ToolbarButton
        render={<MenuTrigger />}
        className="tool swatchTool"
        title={title}
        aria-label={title}
        onMouseDown={keepFocus}
        style={current ? ({ '--current': current } as React.CSSProperties) : {}}
      >
        {icon}
      </ToolbarButton>
      <MenuContent className="menu swatchMenu" finalFocus={() => ref.current}>
        {items}
      </MenuContent>
    </Menu>
  )
  /** A tool's menu, inside the More menu. */
  const sub = (name: string, icon: ReactNode, items: ReactNode) => (
    <MenuSub>
      <MenuSubTrigger>
        {icon}
        <span className="menuText">{name}</span>
        <ChevronRight size={15} aria-hidden="true" />
      </MenuSubTrigger>
      <MenuSubContent className="menu swatchMenu">{items}</MenuSubContent>
    </MenuSub>
  )
  /** A tool as an item of the More menu. */
  const item = (
    name: string,
    icon: ReactNode,
    action: () => void,
    on = false,
  ) => (
    <MenuItem onSelect={action}>
      {icon}
      <span className="menuText">{name}</span>
      {on && <Check size={15} aria-label="Current" />}
    </MenuItem>
  )
  const AlignIcon =
    ALIGNMENTS.find(([value]) => value === format.align)?.[2] ?? AlignLeft

  const colorItems = swatchItems(format.color, COLORS, 'foreColor')
  const highlightItems = swatchItems(
    format.highlight,
    HIGHLIGHTS,
    'hiliteColor',
  )
  const fontItems = (
    <>
      <MenuGroup>
        <MenuGroupLabel className="menuLabel">Size</MenuGroupLabel>
        {SIZES.map(([name, value]) =>
          choice(name, format.size === value, () => setSize(value)),
        )}
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel className="menuLabel">Font</MenuGroupLabel>
        {FONTS.map(([name, value]) =>
          choice(
            name,
            format.font === fontKey(value),
            () => (value ? run('fontName', value, true) : unstyle('fontName')),
            { fontFamily: value || undefined },
          ),
        )}
      </MenuGroup>
    </>
  )
  const alignItems = (
    <>
      {ALIGNMENTS.map(([value, name, Icon, command]) => (
        <MenuItem key={value} onSelect={() => run(command)}>
          <Icon size={16} aria-hidden="true" />
          <span className="menuText">{name}</span>
          {format.align === value && <Check size={15} aria-label="Current" />}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem onSelect={() => run('indent')}>
        <IndentIncrease size={16} aria-hidden="true" />
        <span className="menuText">Indent more</span>
      </MenuItem>
      <MenuItem onSelect={() => run('outdent')}>
        <IndentDecrease size={16} aria-hidden="true" />
        <span className="menuText">Indent less</span>
      </MenuItem>
    </>
  )
  const tableItems = (
    <>
      {choice('Insert row above', false, () => changeTable('row-above'))}
      {choice('Insert row below', false, () => changeTable('row-below'))}
      {format.table === 'plain' && (
        <>
          {choice('Insert column left', false, () =>
            changeTable('column-left'),
          )}
          {choice('Insert column right', false, () =>
            changeTable('column-right'),
          )}
        </>
      )}
      <MenuSeparator />
      {choice('Delete row', false, () => changeTable('delete-row'))}
      {format.table === 'plain' &&
        choice('Delete column', false, () => changeTable('delete-column'))}
      {choice('Delete table', false, () => changeTable('delete-table'))}
    </>
  )

  const bar = (
    <Toolbar
      className="toolbar"
      aria-label="Formatting"
      controller={toolbar}
      data-hosted={toolbarHost ? '' : undefined}
    >
      {!shed.has('history') && (
        <>
          {tool('Undo', <Undo2 size={17} />, () => run('undo'))}
          {tool('Redo', <Redo2 size={17} />, () => run('redo'))}
          <ToolbarSeparator className="toolGap" />
        </>
      )}
      <Menu presentation="auto">
        <ToolbarButton
          render={<MenuTrigger />}
          className="tool styleTool"
          title="Text style"
          aria-label={
            'Text style: ' + STYLES.find(([v]) => v === format.block)![1]
          }
          onMouseDown={keepFocus}
        >
          <span>{STYLES.find(([v]) => v === format.block)![1]}</span>
          <ChevronDown size={14} />
        </ToolbarButton>
        <MenuContent
          className="menu swatchMenu styleMenu"
          finalFocus={() => ref.current}
        >
          {STYLES.map(([value, name]) => (
            <MenuItem
              key={value}
              data-style={value}
              onSelect={() => value !== format.block && setBlock(value)}
            >
              <span className="menuText">{name}</span>
              {format.block === value && (
                <Check size={15} aria-label="Current" />
              )}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      {!shed.has('font') && (
        <Menu presentation="auto">
          <ToolbarButton
            render={<MenuTrigger />}
            className="tool"
            title="Font and size"
            aria-label="Font and size"
            onMouseDown={keepFocus}
          >
            <ALargeSmall size={19} />
          </ToolbarButton>
          <MenuContent
            className="menu swatchMenu"
            finalFocus={() => ref.current}
          >
            {fontItems}
          </MenuContent>
        </Menu>
      )}
      <ToolbarSeparator className="toolGap" />
      {tool(
        hint('Bold', 'editor.bold'),
        <Bold size={17} />,
        () => run('bold'),
        format.bold,
      )}
      {tool(
        hint('Italic', 'editor.italic'),
        <Italic size={17} />,
        () => run('italic'),
        format.italic,
      )}
      {tool(
        hint('Underline', 'editor.underline'),
        <Underline size={17} />,
        () => run('underline'),
        format.underline,
      )}
      {!shed.has('strike') &&
        tool(
          hint('Strikethrough', 'editor.strike'),
          <Strikethrough size={17} />,
          () => run('strikeThrough'),
          format.strike,
        )}
      {!shed.has('color') &&
        swatches(
          'Text colour',
          <Baseline size={17} />,
          format.color,
          colorItems,
        )}
      {!shed.has('highlight') &&
        swatches(
          'Highlight',
          <Highlighter size={17} />,
          format.highlight,
          highlightItems,
        )}
      <ToolbarSeparator className="toolGap" />
      {!shed.has('lists') && (
        <>
          {tool(
            hint('Bulleted list', 'editor.bulleted'),
            <List size={17} />,
            () => run('insertUnorderedList'),
            format.ul,
          )}
          {tool(
            hint('Numbered list', 'editor.numbered'),
            <ListOrdered size={17} />,
            () => run('insertOrderedList'),
            format.ol,
          )}
        </>
      )}
      {!shed.has('align') && (
        <Menu presentation="auto">
          <ToolbarButton
            render={<MenuTrigger />}
            className="tool"
            title="Alignment and indent"
            aria-label="Alignment and indent"
            onMouseDown={keepFocus}
          >
            <AlignIcon size={17} />
          </ToolbarButton>
          <MenuContent
            className="menu swatchMenu"
            finalFocus={() => ref.current}
          >
            {alignItems}
          </MenuContent>
        </Menu>
      )}
      <ToolbarSeparator className="toolGap" />
      {tool(
        hint('Link', 'editor.link'),
        <Link2 size={17} />,
        openLink,
        !!linkUi?.link,
      )}
      {onImage && tool('Insert image', <ImagePlus size={17} />, pickImage)}
      <EmojiPicker
        editor={ref}
        onPick={(emoji) => {
          restore()
          exec('insertText', emoji)
          changed()
        }}
      />
      {shed.has('table') ? (
        <TablePicker
          editor={ref}
          onInsert={insertTable}
          anchor={more}
          open={tableOpen}
          onOpenChange={setTableOpen}
        />
      ) : format.table ? (
        <Menu presentation="auto">
          <ToolbarButton
            render={<MenuTrigger />}
            className="tool"
            title="Change table"
            aria-label="Change table"
            aria-pressed
            onMouseDown={keepFocus}
          >
            <Table2 size={17} />
          </ToolbarButton>
          <MenuContent
            className="menu swatchMenu"
            finalFocus={() => ref.current}
          >
            {tableItems}
          </MenuContent>
        </Menu>
      ) : (
        <TablePicker editor={ref} onInsert={insertTable} />
      )}
      <Menu presentation="auto">
        <ToolbarButton
          ref={more}
          render={<MenuTrigger />}
          className="tool"
          title="More formatting"
          aria-label="More formatting"
          onMouseDown={keepFocus}
        >
          <Ellipsis size={17} />
        </ToolbarButton>
        <MenuContent className="menu swatchMenu" finalFocus={() => ref.current}>
          {shed.has('history') && (
            <>
              {item('Undo', <Undo2 size={16} aria-hidden="true" />, () =>
                run('undo'),
              )}
              {item('Redo', <Redo2 size={16} aria-hidden="true" />, () =>
                run('redo'),
              )}
              <MenuSeparator />
            </>
          )}
          {shed.has('font') &&
            sub(
              'Font and size',
              <ALargeSmall size={16} aria-hidden="true" />,
              fontItems,
            )}
          {shed.has('color') &&
            sub(
              'Text colour',
              <Baseline size={16} aria-hidden="true" />,
              colorItems,
            )}
          {shed.has('highlight') &&
            sub(
              'Highlight',
              <Highlighter size={16} aria-hidden="true" />,
              highlightItems,
            )}
          {shed.has('lists') && (
            <>
              {item(
                'Bulleted list',
                <List size={16} aria-hidden="true" />,
                () => run('insertUnorderedList'),
                format.ul,
              )}
              {item(
                'Numbered list',
                <ListOrdered size={16} aria-hidden="true" />,
                () => run('insertOrderedList'),
                format.ol,
              )}
            </>
          )}
          {shed.has('align') &&
            sub(
              'Alignment and indent',
              <AlignIcon size={16} aria-hidden="true" />,
              alignItems,
            )}
          {shed.has('table') &&
            (format.table
              ? sub(
                  'Change table',
                  <Table2 size={16} aria-hidden="true" />,
                  tableItems,
                )
              : item(
                  'Insert table…',
                  <Table2 size={16} aria-hidden="true" />,
                  () => setTableOpen(true),
                ))}
          {shed.size > 0 && <MenuSeparator />}
          {shed.has('strike') &&
            item(
              'Strikethrough',
              <Strikethrough size={16} aria-hidden="true" />,
              () => run('strikeThrough'),
              format.strike,
            )}
          <MenuItem onSelect={() => run('superscript')}>
            <Superscript size={16} aria-hidden="true" />
            <span className="menuText">Superscript</span>
            {format.superscript && <Check size={15} aria-label="Current" />}
          </MenuItem>
          <MenuItem onSelect={() => run('subscript')}>
            <Subscript size={16} aria-hidden="true" />
            <span className="menuText">Subscript</span>
            {format.subscript && <Check size={15} aria-label="Current" />}
          </MenuItem>
          <MenuItem onSelect={toggleCode}>
            <Code size={16} aria-hidden="true" />
            <span className="menuText">Inline code</span>
            {format.code && <Check size={15} aria-label="Current" />}
          </MenuItem>
          <MenuItem onSelect={() => insertHtml(RULE)}>
            <Minus size={16} aria-hidden="true" />
            <span className="menuText">Dividing line</span>
          </MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={clearFormatting}>
            <RemoveFormatting size={16} aria-hidden="true" />
            <span className="menuText">
              {hint('Clear formatting', 'editor.clear')}
            </span>
          </MenuItem>
        </MenuContent>
      </Menu>
      <input
        ref={colorInput}
        type="color"
        className="visuallyHidden"
        tabIndex={-1}
        aria-label="Choose a colour"
        onChange={(e) => run(colorCommand.current, e.target.value, true)}
      />
    </Toolbar>
  )

  return (
    <div ref={frame} className="editor" data-compact={compact || undefined}>
      {toolbarHost ? createPortal(bar, toolbarHost) : bar}
      <div
        ref={ref}
        className="editorBody"
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        aria-placeholder={placeholder}
        data-empty={empty || undefined}
        data-placeholder={placeholder}
        spellCheck
        suppressContentEditableWarning
        onInput={(e) => {
          const input = e.nativeEvent as InputEvent
          if (!input.isComposing && input.inputType === 'insertText')
            if (input.data === ' ') autoFormat(' ')
          // Deleting everything starts over, instead of leaving an empty
          // bullet, heading or code block to type into.
          if (/^delete/.test(input.inputType)) {
            const el = ref.current!
            const at = document.getSelection()?.anchorNode
            if (
              !el.textContent?.trim() &&
              !el.querySelector('img,hr,table') &&
              el.querySelectorAll('li,pre,h1,h2,h3').length <= 1 &&
              around(el, at, 'li,pre,h1,h2,h3')
            ) {
              leaveList()
              exec('formatBlock', 'div')
              el.querySelectorAll('div[style]').forEach((n) =>
                n.removeAttribute('style'),
              )
            }
          }
          changed()
        }}
        onKeyDown={(e) => {
          if (e.altKey && e.key === 'F10') {
            e.preventDefault()
            toolbar.focus()
            return
          }
          if (
            (e.metaKey || e.ctrlKey) &&
            e.shiftKey &&
            e.key.toLowerCase() === 'v'
          )
            plainPaste.current = Date.now()
          if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
            // A line of code is followed by another; an empty one ends it.
            const el = ref.current!
            const at = document.getSelection()?.anchorNode
            const pre = around<HTMLElement>(el, at, 'pre')
            if (pre && !pre.closest('.gmail_quote')) {
              e.preventDefault()
              const last = pre.lastChild
              const ended =
                last?.nodeName === 'BR' &&
                last.previousSibling?.nodeName === 'BR' &&
                at === pre &&
                document.getSelection()!.anchorOffset >=
                  pre.childNodes.length - 1
              if (e.shiftKey || !ended) exec('insertLineBreak')
              else {
                last.previousSibling!.remove()
                last.remove()
                caretIn(pre.insertAdjacentElement('afterend', blankLine())!)
              }
              changed()
              return
            }
            autoFormat('\n')
          }
          // Tab moves between a table's cells and nests list items; elsewhere it leaves the editor as usual.
          if (e.key === 'Tab' && !e.altKey && !e.metaKey && !e.ctrlKey) {
            const sel = document.getSelection()
            let node = sel?.anchorNode ?? null
            if (node && node.nodeType !== Node.ELEMENT_NODE)
              node = node.parentNode
            const cell = (node as Element | null)?.closest('li,td,th')
            if (
              cell &&
              cell.tagName !== 'LI' &&
              ref.current!.contains(cell) &&
              // Mail in a quote is often laid out as a table.
              !cell.closest('.gmail_quote')
            ) {
              e.preventDefault()
              const at = cell as HTMLTableCellElement
              const to = nextCell(at, e.shiftKey)
              if (to) caretIn(to, true)
              else if (!e.shiftKey) changeTable('row-below')
              readFormat()
              return
            }
            const li = (node as Element | null)?.closest('li')
            if (li && ref.current!.contains(li)) {
              e.preventDefault()
              run(e.shiftKey ? 'outdent' : 'indent')
            }
          }
        }}
        onClick={(e) => {
          const picture = e.target as Element
          setImage(
            picture instanceof HTMLImageElement &&
              !picture.closest('.gmail_quote')
              ? picture
              : null,
          )
          // Cmd/Ctrl-click opens a link, as in other editors.
          const a = (e.target as Element).closest?.('a[href]')
          if (a && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            window.open((a as HTMLAnchorElement).href, '_blank', 'noopener')
          }
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files]
          if (files.length) {
            e.preventDefault()
            void addFiles(files)
            return
          }
          e.preventDefault()
          const plain = Date.now() - plainPaste.current < 1000
          plainPaste.current = 0
          const html = plain ? '' : e.clipboardData.getData('text/html')
          const text = e.clipboardData.getData('text/plain')
          const url = text.trim()
          if (!html && PASTED_URL.test(url) && normalizeUrl(url)) {
            // A pasted address links the selected text, or is a link itself.
            if (saved.current && !saved.current.collapsed)
              run('createLink', normalizeUrl(url)!)
            else insertHtml(`<a href="${escape(url)}">${escape(url)}</a>`)
            ref.current!.querySelectorAll('a').forEach((a) => {
              a.target = '_blank'
              a.rel = 'noopener noreferrer'
            })
            changed()
          } else if (html) insertHtml(ruleTables(cleanHtml(html, true)))
          else if (text) {
            restore()
            exec('insertText', text)
            changed()
          }
        }}
        onDragStart={() => (internalDrag.current = true)}
        onDragEnd={() => (internalDrag.current = false)}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files]
          if (files.length) {
            e.preventDefault()
            caretAt(e.clientX, e.clientY)
            void addFiles(files)
            return
          }
          // Moving text within the editor is safe; anything from outside is
          // cleaned like a paste.
          if (internalDrag.current) return
          const html = e.dataTransfer.getData('text/html')
          const text = e.dataTransfer.getData('text/plain')
          if (!html && !text) return
          e.preventDefault()
          caretAt(e.clientX, e.clientY)
          if (html) insertHtml(ruleTables(cleanHtml(html, true)))
          else {
            restore()
            exec('insertText', text)
            changed()
          }
        }}
      />
      <LinkPopover
        ui={linkUi}
        editor={ref}
        range={saved}
        onClose={() => setLinkUi(null)}
        onEdit={() =>
          setLinkUi((ui) => ui && { ...ui, mode: 'edit', withText: true })
        }
        onApply={applyLink}
        onRemove={removeLink}
      />
      <ImagePopover
        image={image}
        editor={ref}
        onClose={() => setImage(null)}
        onChange={changed}
      />
    </div>
  )
}

function LinkPopover({
  ui,
  editor,
  range,
  onClose,
  onEdit,
  onApply,
  onRemove,
}: {
  ui: LinkUi | null
  editor: React.RefObject<HTMLDivElement | null>
  range: React.RefObject<Range | null>
  onClose: () => void
  onEdit: () => void
  onApply: (url: string, text: string) => void
  onRemove: () => void
}) {
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  // Rendered outside the compose form, so Enter and Escape here stay here.
  const [container, setContainer] = useState<HTMLElement | null>(null)
  useEffect(() => setContainer(document.body), [])
  const editing = ui?.mode === 'edit'
  useEffect(() => {
    if (!ui) return
    setError('')
    if (ui.link) {
      setUrl(ui.link.getAttribute('href') ?? '')
      setText(ui.link.textContent ?? '')
    } else {
      setUrl('')
      setText(range.current?.toString() ?? '')
    }
  }, [ui, range])
  // Opening focuses the address; so does switching from the bubble to editing.
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!editing) return
    const frame = requestAnimationFrame(() =>
      content.current
        ?.querySelector<HTMLInputElement>('[data-autofocus]')
        ?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [editing])

  // Point at the link, or the selection when inserting one.
  const anchor = ui?.link ?? {
    getBoundingClientRect: () => {
      const r = range.current
      const rect = r?.getClientRects()[0] ?? r?.getBoundingClientRect()
      if (rect && (rect.width || rect.height)) return rect
      return editor.current!.getBoundingClientRect()
    },
  }
  const submit = () => {
    const next = normalizeUrl(url)
    if (!next) {
      setError('Enter a web address like example.com, or an email address.')
      return
    }
    onApply(next, text.trim())
  }
  const href = ui?.link?.getAttribute('href') ?? ''

  if (!container) return null
  return (
    <Popover
      open={!!ui}
      onOpenChange={(open) => !open && onClose()}
      container={container}
    >
      <PopoverContent
        ref={content}
        className="menu linkPopover"
        anchor={ui ? anchor : null}
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        initialFocus={editing ? '[data-autofocus]' : 'none'}
        finalFocus={() => editor.current}
        data-mode={ui?.mode}
      >
        {editing ? (
          <form
            className="linkForm"
            noValidate
            onSubmit={(e) => {
              // Don't let the submit reach the compose form around the editor.
              e.preventDefault()
              e.stopPropagation()
              submit()
            }}
          >
            <PopoverTitle className="visuallyHidden">
              {ui?.link ? 'Edit link' : 'Insert link'}
            </PopoverTitle>
            {ui?.withText && (
              <label className="linkField">
                <span>Text</span>
                <Input
                  value={text}
                  onValueChange={setText}
                  placeholder="Text to show"
                  autoComplete="off"
                />
              </label>
            )}
            <label className="linkField">
              <span>Link</span>
              <Input
                value={url}
                onValueChange={(v) => {
                  setUrl(v)
                  setError('')
                }}
                placeholder="example.com or name@example.com"
                data-autofocus=""
                type="url"
                inputMode="url"
                autoComplete="url"
                autoCapitalize="off"
                spellCheck={false}
                aria-invalid={!!error || undefined}
                aria-describedby={error ? 'link-error' : undefined}
              />
            </label>
            {error && (
              <p className="linkError" id="link-error" role="alert">
                {error}
              </p>
            )}
            <div className="linkActions">
              {ui?.link && (
                <Button className="ghost small danger" onClick={onRemove}>
                  Remove
                </Button>
              )}
              <span className="grow" />
              <Button className="ghost small" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" className="primary small">
                {ui?.link ? 'Save' : 'Insert'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="linkView">
            <PopoverTitle className="visuallyHidden">Link</PopoverTitle>
            <a
              className="linkHref"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              title={href}
            >
              <ExternalLink size={14} aria-hidden="true" />
              <span>{href.replace(/^mailto:/i, '')}</span>
            </a>
            <Button
              className="ghost icon small"
              aria-label="Edit link"
              title="Edit link"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onEdit}
            >
              <Pencil size={15} />
            </Button>
            <Button
              className="ghost icon small"
              aria-label="Remove link"
              title="Remove link"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onRemove}
            >
              <Unlink size={15} />
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
