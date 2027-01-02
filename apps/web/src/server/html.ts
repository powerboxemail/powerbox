/**
 * HTML sanitizer for mail, built on the Workers HTMLRewriter.
 *
 * Received mail is untrusted. It is cleaned here with an allowlist, then shown
 * in a sandboxed iframe that can't run scripts, under a strict CSP. Each layer
 * holds on its own: anything the allowlist missed still can't run or load.
 *
 * - Scripts, frames, forms, embeds, SVG, MathML, <base>, <meta>, <link> and
 *   comments are removed. Unknown elements are unwrapped (content kept).
 * - Only listed attributes survive. Event handlers never do.
 * - Links may only be http, https, mailto or tel, and open in a new tab
 *   without a referrer.
 * - Remote images, CSS backgrounds and fonts are removed unless the viewer
 *   allows them, and then only through powerbox's signed image proxy.
 *   Tracking pixels (tiny or hidden remote images) are always removed.
 * - CSS is decoded before checking (so escapes can't hide url() or
 *   expression()), and dangerous constructs are stripped.
 */

/** Bump when the rules change, so cached output is rebuilt. */
export const SANITIZER_VERSION = 5

export type SanitizeOptions = {
  /** display: received or stored mail shown to the owner. outgoing: mail being sent. */
  mode: 'display' | 'outgoing'
  /** Load remote images (display mode), through `proxy`. */
  remote?: boolean
  /** Returns a same-origin proxy URL for a remote image. */
  proxy?: (url: string) => Promise<string>
  /** Maps a cid: reference to a URL (display) or keeps it (outgoing). */
  cid?: (cid: string) => string | null
  /** Outgoing: maps an editor image URL to `cid:...`, or null to drop it. */
  upload?: (src: string) => string | null
}

export type Sanitized = { html: string; blocked: number; trackers: number }

const DROP = new Set([
  'script',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'noframes',
  'object',
  'embed',
  'noembed',
  'applet',
  'param',
  'svg',
  'math',
  'template',
  'video',
  'audio',
  'source',
  'track',
  'canvas',
  'dialog',
  'portal',
  'fencedframe',
  'title',
  'meta',
  'link',
  'base',
  'input',
  'button',
  'select',
  'textarea',
  'option',
  'optgroup',
  'datalist',
  'keygen',
  'output',
  'map',
  'area',
  'slot',
  'xml',
  'xmp',
  'plaintext',
  'marquee',
  'blink',
  'bgsound',
  'layer',
  'ilayer',
  'menu',
  'search',
  'selectedcontent',
])

const ALLOWED = new Set([
  'a',
  'abbr',
  'acronym',
  'address',
  'article',
  'aside',
  'b',
  'bdi',
  'bdo',
  'big',
  'blockquote',
  'br',
  'caption',
  'center',
  'cite',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'details',
  'dfn',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'font',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'label',
  'li',
  'main',
  'mark',
  'nav',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'samp',
  'section',
  'small',
  'span',
  'strike',
  'strong',
  'style',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'tt',
  'u',
  'ul',
  'var',
  'wbr',
])

const ATTRIBUTES = new Set([
  'style',
  'class',
  'id',
  'dir',
  'lang',
  'title',
  'align',
  'valign',
  'width',
  'height',
  'bgcolor',
  'color',
  'border',
  'cellpadding',
  'cellspacing',
  'colspan',
  'rowspan',
  'face',
  'size',
  'alt',
  'href',
  'src',
  'start',
  'type',
  'reversed',
  'span',
  'nowrap',
  'abbr',
  'scope',
  'headers',
  'background',
  'datetime',
  'cite',
  'open',
  'role',
  'aria-label',
  'aria-hidden',
  'hspace',
  'vspace',
  'frame',
  'rules',
  'summary',
  'clear',
  'noshade',
  'compact',
  'value',
  'data-signature',
])

const SCHEMES = /^(?:https?:|mailto:|tel:)/i
const DATA_IMAGE =
  /^data:image\/(?:png|gif|jpe?g|webp|bmp);base64,[a-z0-9+/=\s]+$/i
const MAX_DATA_URL = 512 * 1024

/** Decodes CSS escapes so checks see what the browser would. */
function decodeCss(css: string) {
  return css
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => {
      const code = parseInt(hex, 16)
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : ''
    })
    .replace(/\\(.)/g, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

type Stats = { blocked: number; trackers: number }

/** Mail has no page address to take a scheme from, so `//host/…` is https. */
const absolute = (url: string) =>
  url.trim().replace(/^\/\/(?=[^/])/, 'https://')
const percentDecoded = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

async function cleanUrl(
  raw: string,
  o: SanitizeOptions,
  stats: Stats,
): Promise<string | null> {
  const url = absolute(raw.trim().replace(/^['"]|['"]$/g, ''))
  if (/^cid:/i.test(url)) {
    // A cid: URL may percent-encode the Content-ID it names (RFC 2392).
    const cid = url.slice(4)
    return o.cid?.(cid) ?? o.cid?.(percentDecoded(cid)) ?? null
  }
  if (DATA_IMAGE.test(url) && url.length <= MAX_DATA_URL) return url
  if (o.mode === 'outgoing') {
    const mapped = o.upload?.(url)
    if (mapped !== undefined && mapped !== null) return mapped
    return /^https:\/\//i.test(url) ? url : null
  }
  if (!/^https?:\/\//i.test(url)) return null
  if (!o.remote || !o.proxy) {
    stats.blocked++
    return null
  }
  return o.proxy(url)
}

/** Sanitizes a CSS declaration list or stylesheet. */
export async function cleanCss(
  css: string,
  o: SanitizeOptions,
  stats: Stats = { blocked: 0, trackers: 0 },
) {
  let text = decodeCss(css)
    .replace(/[^;{}]*expression\s*\([^;{}]*/gi, '')
    .replace(/(?:java|vb)script\s*:/gi, '')
    .replace(/-moz-binding\s*:[^;}]*/gi, '')
    .replace(/behavior\s*:[^;}]*/gi, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/@(?:-[a-z]+-)?document[^{]*/gi, '@media not all ')
    .replace(/@charset[^;]*;?/gi, '')
  // Rewrite every url(...) in one pass.
  const parts: string[] = []
  let last = 0
  for (const match of text.matchAll(/url\s*\(\s*([^)]*?)\s*\)/gi)) {
    parts.push(text.slice(last, match.index))
    const clean = await cleanUrl(match[1], o, stats)
    parts.push(clean ? `url("${clean.replace(/["\\\n\r]/g, '')}")` : 'none')
    last = match.index! + match[0].length
  }
  parts.push(text.slice(last))
  text = parts.join('')
  // Never let a stylesheet close its own <style> element.
  return text.replace(/<\/?\s*style/gi, '').replace(/</g, '\\3c ')
}

const tiny = (v: string | null) => {
  if (!v) return false
  const n = parseFloat(v)
  return Number.isFinite(n) && n <= 2
}
function hidden(style: string) {
  const s = decodeCss(style).toLowerCase()
  return (
    /display\s*:\s*none/.test(s) ||
    /visibility\s*:\s*hidden/.test(s) ||
    /opacity\s*:\s*0(?:\.0*)?\s*(?:;|$)/.test(s) ||
    /(?:^|[;\s])(?:max-)?(?:width|height)\s*:\s*[0-2](?:\.\d+)?px/.test(s)
  )
}

/**
 * HTMLRewriter hands over attribute values as written (`&amp;` and all) and
 * writes them back escaping only quotes. URLs are checked and proxied
 * decoded, then escaped again.
 */
const fromAttribute = (value: string) => decodeEntities(value)
const toAttribute = (value: string) => value.replace(/&/g, '&amp;')

/** HTMLRewriter's attribute list (its Element type clashes with the DOM's). */
const attributesOf = (el: { attributes: unknown }) => [
  ...(el.attributes as Iterable<[string, string]>),
]

export async function sanitizeHtml(
  html: string,
  o: SanitizeOptions,
): Promise<Sanitized> {
  const stats: Stats = { blocked: 0, trackers: 0 }
  let styleText = ''
  const rewriter = new HTMLRewriter()
    .on('*', {
      async element(el) {
        const tag = el.tagName.toLowerCase()
        if (DROP.has(tag)) {
          el.remove()
          return
        }
        if (!ALLOWED.has(tag)) {
          el.removeAndKeepContent()
          return
        }
        for (const [name] of attributesOf(el)) {
          const n = name.toLowerCase()
          if (!ATTRIBUTES.has(n) || n.startsWith('on')) el.removeAttribute(name)
        }
        if (tag === 'style') {
          for (const [name] of attributesOf(el)) el.removeAttribute(name)
          return
        }
        let style = el.getAttribute('style')
        if (tag === 'img') {
          const src = absolute(fromAttribute(el.getAttribute('src') ?? ''))
          const remote = /^https?:/i.test(src)
          if (
            remote &&
            o.mode === 'display' &&
            (tiny(el.getAttribute('width')) ||
              tiny(el.getAttribute('height')) ||
              (style && hidden(style)))
          ) {
            stats.trackers++
            el.remove()
            return
          }
          const clean = src ? await cleanUrl(src, o, stats) : null
          if (clean) el.setAttribute('src', toAttribute(clean))
          else {
            el.removeAttribute('src')
            // With nothing to show, browsers draw an empty box. Hidden inline
            // and !important, as mail often sets display on its images. One
            // that can never load keeps its alt text, if it has any.
            if (
              o.mode === 'display' &&
              (remote || !el.getAttribute('alt')?.trim())
            )
              style = 'display:none!important'
          }
        } else if (el.hasAttribute('src')) el.removeAttribute('src')
        if (el.hasAttribute('background')) {
          const clean = await cleanUrl(
            fromAttribute(el.getAttribute('background')!),
            o,
            stats,
          )
          if (clean) el.setAttribute('background', toAttribute(clean))
          else el.removeAttribute('background')
        }
        if (style !== null) {
          const clean = (await cleanCss(style, o, stats)).trim()
          if (clean) el.setAttribute('style', clean)
          else el.removeAttribute('style')
        }
        if (el.hasAttribute('href')) {
          const href = (el.getAttribute('href') ?? '').trim()
          if (tag !== 'a' || !SCHEMES.test(href)) el.removeAttribute('href')
          else {
            el.setAttribute('target', '_blank')
            el.setAttribute('rel', 'noopener noreferrer nofollow')
          }
        }
        if (
          el.hasAttribute('cite') &&
          !/^https?:/i.test(el.getAttribute('cite')!)
        )
          el.removeAttribute('cite')
      },
    })
    .on('style', {
      async text(chunk) {
        styleText += chunk.text
        if (!chunk.lastInTextNode) {
          chunk.remove()
          return
        }
        const css = styleText
        styleText = ''
        chunk.replace(await cleanCss(css, o, stats), { html: true })
      },
    })
    .onDocument({
      comments(c) {
        c.remove()
      },
      doctype() {},
    })
  const out = await rewriter
    .transform(
      new Response(html, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    )
    .text()
  // HTMLRewriter can't remove a doctype, and the frame supplies its own.
  return { html: out.replace(/<!doctype[^>]*>/gi, '').trim(), ...stats }
}

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => entities[c])

const TEXT_BLOCK = 'white-space:pre-wrap;word-wrap:break-word'
const QUOTED_LINE = /^\s*>/
const WROTE_LINE = /(?:wrote|writes)\s*:\s*$/i

/**
 * Plain text as HTML, with links made clickable. With `quotes`, quoted lines
 * ("> …") that end the message, and the "On …, X wrote:" line above them, go
 * in a block of their own the reader can fold away.
 */
export function textToHtml(text: string, options: { quotes?: boolean } = {}) {
  const html = (part: string) =>
    escapeHtml(part).replace(
      /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g,
      (url) => `<a href="${url}">${url}</a>`,
    )
  const whole = `<div style="${TEXT_BLOCK}">${html(text)}</div>`
  if (!options.quotes) return whole
  const lines = text.split(/\r?\n/)
  let i = lines.length
  while (i > 0 && (QUOTED_LINE.test(lines[i - 1]) || !lines[i - 1].trim())) i--
  if (!lines.slice(i).some((l) => QUOTED_LINE.test(l))) return whole
  // The attribution can wrap onto a second line ("On …, Name <\na@b.c> wrote:").
  if (i > 0 && WROTE_LINE.test(lines[i - 1])) {
    i--
    if (i > 0 && /^On\s/.test(lines[i - 1]) && !/^On\s/.test(lines[i])) i--
  }
  const own = lines.slice(0, i).join('\n').replace(/\s+$/, '')
  if (!own.trim()) return whole
  return (
    `<div style="${TEXT_BLOCK}">${html(own)}</div>` +
    `<div class="pb_text_quote" style="${TEXT_BLOCK}">${html(lines.slice(i).join('\n'))}</div>`
  )
}

const named: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
}
export function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code =
        e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    }
    return named[e.toLowerCase()] ?? m
  })
}

/** The innermost blockquotes: no other blockquote opens inside them. */
const INNERMOST_QUOTE =
  /<blockquote\b[^>]*>((?:(?!<blockquote\b)[\s\S])*?)<\/blockquote>/gi

/**
 * A readable plain-text version of (sanitized) HTML, for multipart mail.
 * Quoted text gets the usual "> " prefix, once per level.
 */
export function htmlToText(html: string) {
  let s = html.replace(/<style[\s\S]*?<\/style>/gi, '')
  for (let depth = 0; depth < 64 && /<blockquote\b/i.test(s); depth++) {
    const next = s.replace(INNERMOST_QUOTE, (_, inner: string) => {
      const quoted = plainText(inner)
        .split('\n')
        .map((line) => (line ? '> ' + line : '>'))
        .join('\n')
      return `<div>${escapeHtml(quoted).replace(/\n/g, '<br>')}</div>`
    })
    if (next === s) break
    s = next
  }
  return plainText(s)
}

function plainText(html: string) {
  return decodeEntities(
    html
      // A line break that ends a block adds no line of its own.
      .replace(/<br\s*\/?>\s*(?=<\/(?:p|div|li|h[1-6]|blockquote)>)/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '\n• ')
      .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|pre|table|ul|ol)>/gi, '\n')
      .replace(/<\/t[dh]>/gi, '\t')
      .replace(/<hr[^>]*>/gi, '\n———\n')
      .replace(
        /<a\s[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
        (_, href: string, label: string) => {
          const text = label.replace(/<[^>]+>/g, '').trim()
          return text && text !== href ? `${text} (${href})` : href
        },
      )
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** The document a sandboxed iframe renders. Its CSP blocks scripts and every load but same-origin images. */
export const FRAME_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'"
