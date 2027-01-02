import { useEffect, useState } from 'react'

import { frameFonts } from './frame-fonts'
import { luminance, parseColor } from './dark-mail'

export type Palette = {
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

/** The app's current colours, resolved to concrete values for the frame. */
export function themePalette(host: HTMLElement): Palette {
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
export function useThemeVersion() {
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

/** The app's own variables, with the values they have now. */
export function themeValues<K extends string>(
  host: HTMLElement,
  names: readonly K[],
) {
  const probe = document.createElement('span')
  probe.style.display = 'none'
  host.appendChild(probe)
  const values = {} as Record<K, string>
  for (const name of names) {
    probe.style.color = `var(--${name})`
    values[name] = getComputedStyle(probe).color
  }
  probe.remove()
  return values
}

/**
 * Keys pressed inside a frame never reach the app (it has no scripts to pass
 * them on), so they're sent on: J/K, E, R… keep working after a click there.
 */
export function forwardKey(e: KeyboardEvent, frame: HTMLIFrameElement) {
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
  frame.dispatchEvent(copy)
  if (copy.defaultPrevented) e.preventDefault()
}
