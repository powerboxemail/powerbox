export type Rgb = { r: number; g: number; b: number; a: number }

export type DarkPalette = {
  bg: string
  surface2: string
  text: string
  muted: string
  link: string
  border: string
  rule: string
}

const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 }

const clamp = (n: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, n))

const encodeSrgb = (linear: number) => {
  const x = clamp(linear, 0, 1)
  return Math.round(
    (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055) * 255,
  )
}

const linearChannel = (c: number) => {
  const s = clamp(c, 0, 255) / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function luminance(c: Rgb): number {
  return (
    0.2126 * linearChannel(c.r) +
    0.7152 * linearChannel(c.g) +
    0.0722 * linearChannel(c.b)
  )
}

export function contrastRatio(y1: number, y2: number): number {
  const hi = Math.max(y1, y2)
  const lo = Math.min(y1, y2)
  return (hi + 0.05) / (lo + 0.05)
}

export function composite(fg: Rgb, bg: Rgb): Rgb {
  const a = fg.a + bg.a * (1 - fg.a)
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
    g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
    b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
    a,
  }
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clamp(t, 0, 1)
  return {
    r: Math.round(a.r + (b.r - a.r) * k),
    g: Math.round(a.g + (b.g - a.g) * k),
    b: Math.round(a.b + (b.b - a.b) * k),
    a: a.a + (b.a - a.a) * k,
  }
}

export function formatRgb(c: Rgb): string {
  const r = clamp(Math.round(c.r), 0, 255)
  const g = clamp(Math.round(c.g), 0, 255)
  const b = clamp(Math.round(c.b), 0, 255)
  if (c.a >= 0.999) return `rgb(${r}, ${g}, ${b})`
  return `rgba(${r}, ${g}, ${b}, ${Number(clamp(c.a, 0, 1).toFixed(3))})`
}

export function rgbToHsl(c: Rgb): { h: number; s: number; l: number } {
  const r = clamp(c.r, 0, 255) / 255
  const g = clamp(c.g, 0, 255) / 255
  const b = clamp(c.b, 0, 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l }
  const s = d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  h *= 60
  if (h < 0) h += 360
  return { h, s, l }
}

export function hslToRgb(h: number, s: number, l: number, a = 1): Rgb {
  const hh = ((h % 360) + 360) % 360
  const ss = clamp(s, 0, 1)
  const ll = clamp(l, 0, 1)
  const c = (1 - Math.abs(2 * ll - 1)) * ss
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = ll - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (hh < 60) [r, g, b] = [c, x, 0]
  else if (hh < 120) [r, g, b] = [x, c, 0]
  else if (hh < 180) [r, g, b] = [0, c, x]
  else if (hh < 240) [r, g, b] = [0, x, c]
  else if (hh < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
    a,
  }
}

function oklabToRgb(L: number, a: number, b: number, alpha: number): Rgb {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_
  return {
    r: encodeSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: encodeSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: encodeSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a: clamp(alpha, 0, 1),
  }
}

function parseNumber(token: string, scale = 1): number {
  if (token === 'none') return 0
  if (token.endsWith('%')) return (parseFloat(token) / 100) * scale
  return parseFloat(token)
}

function parseAngle(token: string): number {
  if (token === 'none') return 0
  const n = parseFloat(token)
  if (token.endsWith('rad')) return (n * 180) / Math.PI
  if (token.endsWith('turn')) return n * 360
  if (token.endsWith('grad')) return n * 0.9
  return n
}

export function parseColor(raw: string | null | undefined): Rgb | null {
  if (!raw) return null
  const s = raw.trim().toLowerCase()
  if (!s || s === 'none') return null
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }

  if (s[0] === '#') {
    const hex = s.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16)
      const g = parseInt(hex[1]! + hex[1]!, 16)
      const b = parseInt(hex[2]! + hex[2]!, 16)
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1
      return Number.isNaN(r + g + b + a) ? null : { r, g, b, a }
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
      return Number.isNaN(r + g + b + a) ? null : { r, g, b, a }
    }
    return null
  }

  const fn = /^([a-z]+)\(([^)]+)\)$/.exec(s)
  if (!fn) return null
  const name = fn[1]!
  const inner = fn[2]!.trim()

  if (name === 'rgb' || name === 'rgba') {
    const [channelsPart, alphaPart] = inner.split('/')
    const parts = channelsPart!
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
    if (parts.length < 3) return null
    const r = parseNumber(parts[0]!, 255)
    const g = parseNumber(parts[1]!, 255)
    const b = parseNumber(parts[2]!, 255)
    const aToken = alphaPart?.trim() ?? parts[3]
    const a = aToken !== undefined ? parseNumber(aToken, 1) : 1
    if ([r, g, b, a].some(Number.isNaN)) return null
    return {
      r: clamp(Math.round(r), 0, 255),
      g: clamp(Math.round(g), 0, 255),
      b: clamp(Math.round(b), 0, 255),
      a: clamp(a, 0, 1),
    }
  }

  if (name === 'hsl' || name === 'hsla') {
    const [channelsPart, alphaPart] = inner.split('/')
    const parts = channelsPart!
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
    if (parts.length < 3) return null
    const h = parseAngle(parts[0]!)
    const sat = parseNumber(parts[1]!, 1)
    const lig = parseNumber(parts[2]!, 1)
    const aToken = alphaPart?.trim() ?? parts[3]
    const a = aToken !== undefined ? parseNumber(aToken, 1) : 1
    if ([h, sat, lig, a].some(Number.isNaN)) return null
    return hslToRgb(h, sat, lig, clamp(a, 0, 1))
  }

  if (name === 'oklch') {
    const [channelsPart, alphaPart] = inner.split('/')
    const parts = channelsPart!.trim().split(/\s+/).filter(Boolean)
    if (parts.length < 3) return null
    const L = parseNumber(parts[0]!, 1)
    const C = parseNumber(parts[1]!, 0.4)
    const H = parseAngle(parts[2]!)
    const a = alphaPart !== undefined ? parseNumber(alphaPart.trim(), 1) : 1
    if ([L, C, H, a].some(Number.isNaN)) return null
    const rad = (H * Math.PI) / 180
    return oklabToRgb(L, C * Math.cos(rad), C * Math.sin(rad), a)
  }

  if (name === 'oklab') {
    const [channelsPart, alphaPart] = inner.split('/')
    const parts = channelsPart!.trim().split(/\s+/).filter(Boolean)
    if (parts.length < 3) return null
    const L = parseNumber(parts[0]!, 1)
    const aCh = parseNumber(parts[1]!, 0.4)
    const bCh = parseNumber(parts[2]!, 0.4)
    const alpha =
      alphaPart !== undefined ? parseNumber(alphaPart.trim(), 1) : 1
    if ([L, aCh, bCh, alpha].some(Number.isNaN)) return null
    return oklabToRgb(L, aCh, bCh, alpha)
  }

  if (name === 'color') {
    const [channelsPart, alphaPart] = inner.split('/')
    const parts = channelsPart!.trim().split(/\s+/).filter(Boolean)
    if (parts.length < 4) return null
    const space = parts[0]!
    const c1 = parseNumber(parts[1]!, 1)
    const c2 = parseNumber(parts[2]!, 1)
    const c3 = parseNumber(parts[3]!, 1)
    const a = alphaPart !== undefined ? parseNumber(alphaPart.trim(), 1) : 1
    if ([c1, c2, c3, a].some(Number.isNaN)) return null
    if (space === 'srgb') {
      return {
        r: clamp(Math.round(c1 * 255), 0, 255),
        g: clamp(Math.round(c2 * 255), 0, 255),
        b: clamp(Math.round(c3 * 255), 0, 255),
        a: clamp(a, 0, 1),
      }
    }
    if (space === 'srgb-linear') {
      return {
        r: encodeSrgb(c1),
        g: encodeSrgb(c2),
        b: encodeSrgb(c3),
        a: clamp(a, 0, 1),
      }
    }
  }

  return null
}

const ALWAYS_MATCH = '(min-width: 0px)'
const NEVER_MATCH = '(min-width: 999999px)'

// Aligns `@media (prefers-color-scheme: ...)` inside `<style>` with the app scheme, not just the OS.
export function rewriteColorSchemeMedia(
  html: string,
  scheme: 'light' | 'dark',
): string {
  if (!/prefers-color-scheme/i.test(html)) return html
  return html.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_, open: string, css: string, close: string) =>
      open +
      css.replace(
        /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi,
        (__, target: string) =>
          target.toLowerCase() === scheme ? ALWAYS_MATCH : NEVER_MATCH,
      ) +
      close,
  )
}

const isNeutral = (c: Rgb, s: number) =>
  s < 0.15 || Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 20

type ResolvedPalette = {
  bg: Rgb
  surface2: Rgb
  text: Rgb
  muted: Rgb
  border: Rgb
  rule: Rgb
}

function resolvePalette(p: DarkPalette): ResolvedPalette {
  return {
    bg: parseColor(p.bg) ?? { r: 24, g: 24, b: 30, a: 1 },
    surface2: parseColor(p.surface2) ?? { r: 36, g: 36, b: 44, a: 1 },
    text: parseColor(p.text) ?? { r: 241, g: 241, b: 246, a: 1 },
    muted: parseColor(p.muted) ?? { r: 185, g: 186, b: 196, a: 1 },
    border: parseColor(p.border) ?? { r: 46, g: 47, b: 56, a: 1 },
    rule: parseColor(p.rule) ?? { r: 78, g: 80, b: 94, a: 1 },
  }
}

function liftToContrast(
  h: number,
  s: number,
  minL: number,
  bgY: number,
  target: number,
): Rgb {
  let lo = clamp(minL, 0, 1)
  let hi = 1
  let best = hslToRgb(h, s, hi)
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2
    const candidate = hslToRgb(h, s, mid)
    if (contrastRatio(luminance(candidate), bgY) >= target) {
      best = candidate
      hi = mid
    } else {
      lo = mid
    }
  }
  return best
}

function adaptBackground(
  c: Rgb,
  p: ResolvedPalette,
  isDivider = false,
): Rgb | null {
  if (c.a <= 0.001) return null
  const y = luminance(c)

  // Subtle dark tints on white (like rgba(0,0,0,0.05) striping) flip to subtle light tints.
  if (c.a < 0.25 && y < 0.15) {
    return { r: 255, g: 255, b: 255, a: clamp(c.a * 1.2, 0.04, 0.18) }
  }

  const { h, s, l } = rgbToHsl(c)
  const neutral = isNeutral(c, s)

  if (neutral) {
    if (y <= 0.28) return null
    if (isDivider) return { ...p.rule, a: c.a }
    if (l >= 0.985) return { ...p.bg, a: c.a }
    if (l >= 0.85) {
      const t = clamp((0.985 - l) / (0.985 - 0.88), 0.35, 1)
      return { ...mixRgb(p.bg, p.surface2, t), a: c.a }
    }
    const t = clamp((0.85 - l) / 0.3, 0.2, 0.75)
    return { ...mixRgb(p.surface2, p.rule, t), a: c.a }
  }

  // Keep vibrant saturated brand buttons and banners; darken light pastel tints.
  if (y <= 0.45) return null
  const targetL = clamp(0.16 + (1 - l) * 0.22, 0.16, 0.24)
  return hslToRgb(h, Math.min(s, 0.48), targetL, c.a)
}

function adaptText(c: Rgb, effectiveBg: Rgb, p: ResolvedPalette): Rgb | null {
  if (c.a <= 0.001) return null
  const bgY = luminance(effectiveBg)
  if (bgY >= 0.35) return null

  const shown = c.a < 0.999 ? composite(c, effectiveBg) : c
  const shownY = luminance(shown)
  const currentContrast = contrastRatio(shownY, bgY)
  if (shownY > bgY && (currentContrast >= 4.5 || shownY >= 0.85)) return null

  // Semi-transparent dark text (e.g. rgba(0,0,0,0.54)) was designed as muted gray on white.
  const source = c.a < 0.999 ? composite(c, WHITE) : c
  const { h, s, l } = rgbToHsl(source)

  let adapted: Rgb
  if (isNeutral(source, s)) {
    let target: Rgb
    if (l <= 0.25) target = p.text
    else {
      const t = clamp((l - 0.25) / 0.3, 0, 1)
      target = mixRgb(p.text, p.muted, t)
    }
    if (contrastRatio(luminance(target), bgY) >= 4.5) adapted = target
    else {
      const { h: th, s: ts, l: tl } = rgbToHsl(target)
      adapted = liftToContrast(th, ts, tl, bgY, 4.8)
    }
  } else {
    const targetS = clamp(s, 0.45, 0.9)
    adapted = liftToContrast(h, targetS, Math.max(l, 0.52), bgY, 5.2)
  }

  return contrastRatio(luminance(adapted), bgY) > currentContrast
    ? adapted
    : null
}

function adaptBorder(c: Rgb, effectiveBg: Rgb, p: ResolvedPalette): Rgb | null {
  if (c.a <= 0.001) return null
  const bgY = luminance(effectiveBg)
  if (bgY >= 0.35) return null

  const { h, s, l } = rgbToHsl(c)
  const y = luminance(c)

  if (isNeutral(c, s)) {
    if (y > 0.35) return { ...(l >= 0.9 ? p.border : p.rule), a: c.a }
    if (y < 0.04 && contrastRatio(y, bgY) < 1.3) return { ...p.rule, a: c.a }
    return null
  }

  if (y > 0.65) return hslToRgb(h, Math.min(s, 0.55), 0.36, c.a)
  if (contrastRatio(y, bgY) < 2.0) {
    const lifted = liftToContrast(h, Math.min(s, 0.8), Math.max(l, 0.42), bgY, 2.5)
    return { ...lifted, a: c.a }
  }
  return null
}

function adaptGradient(bgImage: string, p: ResolvedPalette): string | null {
  let changed = false
  const next = bgImage.replace(/rgba?\([^)]+\)/gi, (token) => {
    const parsed = parseColor(token)
    if (!parsed) return token
    const adapted = adaptBackground(parsed, p)
    if (!adapted) return token
    changed = true
    return formatRgb(adapted)
  })
  return changed ? next : null
}

const SKIP_TAGS = new Set(['HEAD', 'STYLE', 'SCRIPT', 'NOSCRIPT', 'TEMPLATE'])
const NO_TEXT_TAGS = new Set(['BR', 'HR', 'IMG', 'COL', 'COLGROUP', 'WBR'])
const BORDER_SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const

type Patch = {
  el: HTMLElement
  props: [string, string][]
}

// Two passes (read computed styles, then apply `!important` writes) avoid per-node layout thrashing.
export function adaptDarkDocument(doc: Document, palette: DarkPalette): void {
  const view = doc.defaultView
  const root = doc.documentElement
  const body = doc.body
  if (!view || !root || !body) return

  const p = resolvePalette(palette)
  const patches: Patch[] = []

  const visit = (el: HTMLElement, parentBg: Rgb, overPhoto: boolean) => {
    const tag = el.tagName
    if (SKIP_TAGS.has(tag)) return
    if (el.hasAttribute('data-pb-fold-bar') || el.hasAttribute('data-pb-fold'))
      return

    const style = view.getComputedStyle(el)

    const props: [string, string][] = []
    const bgImage = style.backgroundImage
    const hasPhotoBg = !!bgImage && bgImage !== 'none' && /url\s*\(/i.test(bgImage)
    const hasGradient =
      !!bgImage && !hasPhotoBg && /gradient\s*\(/i.test(bgImage)

    let nextBg = parentBg
    const bgRaw = parseColor(style.backgroundColor)
    if (bgRaw && bgRaw.a > 0.001 && !hasPhotoBg && tag !== 'IMG') {
      const adaptedBg = adaptBackground(bgRaw, p, tag === 'HR')
      const resolvedBg = adaptedBg ?? bgRaw
      if (adaptedBg) props.push(['background-color', formatRgb(adaptedBg)])
      nextBg =
        resolvedBg.a < 0.999 ? composite(resolvedBg, parentBg) : resolvedBg
    }

    if (hasGradient) {
      const adaptedGrad = adaptGradient(bgImage, p)
      if (adaptedGrad) props.push(['background-image', adaptedGrad])
    }

    const insidePhoto = overPhoto || hasPhotoBg
    if (!insidePhoto && !NO_TEXT_TAGS.has(tag)) {
      const fgRaw = parseColor(style.color)
      if (fgRaw) {
        const adaptedFg = adaptText(fgRaw, nextBg, p)
        if (adaptedFg) props.push(['color', formatRgb(adaptedFg)])
      }
    }

    for (const side of BORDER_SIDES) {
      const bStyle = style[`border${side}Style`]
      if (!bStyle || bStyle === 'none' || bStyle === 'hidden') continue
      const bWidth = parseFloat(style[`border${side}Width`] || '0')
      if (!bWidth) continue
      const bColor = parseColor(style[`border${side}Color`])
      if (!bColor) continue
      const adaptedBorder = adaptBorder(bColor, nextBg, p)
      if (adaptedBorder) {
        props.push([`border-${side.toLowerCase()}-color`, formatRgb(adaptedBorder)])
      }
    }

    if (props.length) patches.push({ el, props })

    for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
      if (child instanceof view.HTMLElement || (child as HTMLElement).style) {
        visit(child as HTMLElement, nextBg, insidePhoto)
      }
    }
  }

  // Ensure the root canvas stays dark even if an email stylesheet set html/body white.
  const rootBg = parseColor(view.getComputedStyle(root).backgroundColor)
  if (rootBg && rootBg.a > 0.001) {
    const adaptedRoot = adaptBackground(rootBg, p)
    if (adaptedRoot) {
      patches.push({
        el: root,
        props: [['background-color', formatRgb(adaptedRoot)]],
      })
    }
  }
  visit(body, p.bg, false)

  for (const { el, props } of patches) {
    for (const [name, value] of props) {
      el.style.setProperty(name, value, 'important')
    }
  }
  root.setAttribute('data-pb-ready', '')
}
