import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Baseline,
  Heading2,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Unlink,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  useAppHotkeys,
  useFormatForDisplay,
  useHotkey,
} from '@tanstack/react-hotkeys'

/**
 * A small rich-text editor on contenteditable. Every piece of HTML that
 * enters the page (the saved draft, a paste, a drop) passes through
 * `cleanHtml` first, in an inert document, so nothing in it can run. The
 * server sanitizes again before sending.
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
  /^(?:https:\/\/|\/api\/upload\?id=[0-9a-f-]{36}$|data:image\/(?:png|gif|jpe?g|webp);base64,)/i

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
        !BLOCKS.has(tag) &&
        (strict ||
          !/^(?:h[56]|section|article|header|footer|main|aside|figure|figcaption|label|abbr|cite|q|time|dl|dt|dd|col|colgroup)$/.test(
            tag,
          ))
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
              ([, v]) =>
                v &&
                !/url\(|expression/i.test(v) &&
                !/^(?:transparent|initial|inherit|unset|normal|none|start|left)$/i.test(
                  v,
                ),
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
  ['None', 'transparent'],
  ['Yellow', '#fff3a3'],
  ['Green', '#ccf2d4'],
  ['Blue', '#d2e3fc'],
  ['Pink', '#fad2e7'],
  ['Orange', '#ffe0b2'],
]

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
}

export function RichEditor({
  initial,
  onChange,
  onImage,
  onFiles,
  placeholder,
  label = 'Message',
  compact,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const saved = useRef<Range | null>(null)
  const [active, setActive] = useState<Record<string, boolean>>({})
  const [empty, setEmpty] = useState(!initial)

  useEffect(() => {
    const el = ref.current!
    el.innerHTML = cleanHtml(initial, false)
    setEmpty(!el.textContent?.trim() && !el.querySelector('img'))
    try {
      document.execCommand('defaultParagraphSeparator', false, 'div')
    } catch {
      // Not supported everywhere; the default is fine.
    }
    // Only on mount: the editor owns its content afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const update = () => {
      const sel = document.getSelection()
      if (!sel?.rangeCount || !ref.current?.contains(sel.anchorNode)) return
      saved.current = sel.getRangeAt(0).cloneRange()
      const state: Record<string, boolean> = {}
      for (const c of [
        'bold',
        'italic',
        'underline',
        'strikeThrough',
        'insertUnorderedList',
        'insertOrderedList',
        'justifyCenter',
        'justifyRight',
      ])
        try {
          state[c] = document.queryCommandState(c)
        } catch {
          state[c] = false
        }
      const block = String(
        document.queryCommandValue('formatBlock') || '',
      ).toLowerCase()
      state.h2 = block === 'h2'
      state.blockquote = block === 'blockquote'
      setActive(state)
    }
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [])

  const changed = () => {
    const el = ref.current!
    setEmpty(!el.textContent?.trim() && !el.querySelector('img'))
    onChange(el.innerHTML)
  }
  const restore = () => {
    const el = ref.current!
    el.focus()
    const sel = document.getSelection()
    if (saved.current && sel) {
      sel.removeAllRanges()
      sel.addRange(saved.current)
    }
  }
  const run = (command: string, value?: string) => {
    restore()
    document.execCommand('styleWithCSS', false, 'true')
    document.execCommand(command, false, value)
    changed()
  }
  const block = (tag: string) => run('formatBlock', active[tag] ? 'div' : tag)
  const insertHtml = (html: string) => {
    restore()
    document.execCommand('insertHTML', false, html)
    changed()
  }
  const link = () => {
    const current = saved.current?.toString()
    const href = window.prompt('Link address', 'https://')?.trim()
    if (!href || href === 'https://') return
    const url = /^[a-z]+:/i.test(href) ? href : 'https://' + href
    if (!SAFE_URL.test(url)) return
    if (current) run('createLink', url)
    else insertHtml(`<a href="${escape(url)}">${escape(url)}</a>`)
    ref.current?.querySelectorAll('a').forEach((a) => {
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
    })
  }
  const keys = useAppHotkeys()
  const format = useFormatForDisplay()
  const linkKeys = keys['editor.link'].hotkey
  useHotkey(keys['editor.link'], link, { target: ref })
  const addFiles = async (files: File[]) => {
    const images = onImage
      ? files.filter((f) => /^image\/(?:png|gif|jpe?g|webp)$/.test(f.type))
      : []
    const rest = files.filter((f) => !images.includes(f))
    for (const image of images) {
      const src = await onImage!(image)
      if (src)
        insertHtml(
          `<img src="${escape(src)}" alt="${escape(image.name)}" style="max-width:100%">`,
        )
    }
    if (rest.length) onFiles?.(rest)
  }
  const pickImage = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/png,image/jpeg,image/gif,image/webp'
    input.onchange = () => void addFiles([...(input.files ?? [])])
    input.click()
  }

  const tool = (
    key: string,
    title: string,
    icon: ReactNode,
    action: () => void,
    pressed?: boolean,
  ) => (
    <button
      key={key}
      type="button"
      className="tool"
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      // Keep the selection in the editor while clicking the toolbar.
      onMouseDown={(e) => e.preventDefault()}
      onClick={action}
    >
      {icon}
    </button>
  )
  const swatches = (
    title: string,
    icon: ReactNode,
    list: string[][],
    apply: (value: string) => void,
  ) => (
    <Menu>
      <MenuTrigger
        className="tool"
        title={title}
        aria-label={title}
        onMouseDown={(e) => e.preventDefault()}
      >
        {icon}
      </MenuTrigger>
      <MenuContent className="menu swatchMenu">
        {list.map(([name, value]) => (
          <MenuItem key={name} onSelect={() => apply(value)}>
            <span
              className="swatch"
              style={{ background: value || 'var(--text)' }}
            />
            {name}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )

  return (
    <div className="editor" data-compact={compact || undefined}>
      <div className="toolbar" role="toolbar" aria-label="Formatting">
        {tool(
          'b',
          'Bold (Ctrl+B)',
          <Bold size={16} />,
          () => run('bold'),
          active.bold,
        )}
        {tool(
          'i',
          'Italic (Ctrl+I)',
          <Italic size={16} />,
          () => run('italic'),
          active.italic,
        )}
        {tool(
          'u',
          'Underline (Ctrl+U)',
          <Underline size={16} />,
          () => run('underline'),
          active.underline,
        )}
        {tool(
          's',
          'Strikethrough',
          <Strikethrough size={16} />,
          () => run('strikeThrough'),
          active.strikeThrough,
        )}
        <span className="toolGap" />
        {swatches('Text colour', <Baseline size={16} />, COLORS, (v) =>
          v ? run('foreColor', v) : run('removeFormat'),
        )}
        {swatches('Highlight', <Highlighter size={16} />, HIGHLIGHTS, (v) =>
          run('hiliteColor', v),
        )}
        {!compact && (
          <>
            <span className="toolGap" />
            {tool(
              'h',
              'Heading',
              <Heading2 size={16} />,
              () => block('h2'),
              active.h2,
            )}
            {tool(
              'q',
              'Quote',
              <Quote size={16} />,
              () => block('blockquote'),
              active.blockquote,
            )}
            {tool(
              'ul',
              'Bulleted list',
              <List size={16} />,
              () => run('insertUnorderedList'),
              active.insertUnorderedList,
            )}
            {tool(
              'ol',
              'Numbered list',
              <ListOrdered size={16} />,
              () => run('insertOrderedList'),
              active.insertOrderedList,
            )}
            <span className="toolGap" />
            {tool('al', 'Align left', <AlignLeft size={16} />, () =>
              run('justifyLeft'),
            )}
            {tool(
              'ac',
              'Align centre',
              <AlignCenter size={16} />,
              () => run('justifyCenter'),
              active.justifyCenter,
            )}
            {tool(
              'ar',
              'Align right',
              <AlignRight size={16} />,
              () => run('justifyRight'),
              active.justifyRight,
            )}
          </>
        )}
        <span className="toolGap" />
        {tool(
          'l',
          linkKeys ? `Link (${format(linkKeys)})` : 'Link',
          <Link2 size={16} />,
          link,
        )}
        {tool('ul2', 'Remove link', <Unlink size={16} />, () => run('unlink'))}
        {onImage &&
          tool('img', 'Insert image', <ImagePlus size={16} />, pickImage)}
        {tool('x', 'Clear formatting', <RemoveFormatting size={16} />, () => {
          run('removeFormat')
          run('formatBlock', 'div')
        })}
      </div>
      <div
        ref={ref}
        className="editorBody"
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        data-empty={empty || undefined}
        data-placeholder={placeholder}
        spellCheck
        suppressContentEditableWarning
        onInput={changed}
        onPaste={(e) => {
          const files = [...e.clipboardData.files]
          if (files.length) {
            e.preventDefault()
            void addFiles(files)
            return
          }
          const html = e.clipboardData.getData('text/html')
          e.preventDefault()
          if (html) insertHtml(cleanHtml(html, true))
          else {
            restore()
            document.execCommand(
              'insertText',
              false,
              e.clipboardData.getData('text/plain'),
            )
            changed()
          }
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files]
          if (!files.length) return
          e.preventDefault()
          void addFiles(files)
        }}
      />
    </div>
  )
}
