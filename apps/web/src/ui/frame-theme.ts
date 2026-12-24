import { useEffect, useState } from 'react'

/** Colours for a page inside a frame, which can't see the app's own. */
export type Palette = {
  scheme: 'light' | 'dark'
  bg: string
  text: string
  muted: string
  link: string
  rule: string
}

/** The app's current colours, resolved to concrete values for the frame. */
export function themePalette(host: HTMLElement): Palette {
  const probe = document.createElement('span')
  probe.style.display = 'none'
  host.appendChild(probe)
  const read = (value: string, prop: 'color' | 'backgroundColor' = 'color') => {
    probe.style[prop] = value
    return getComputedStyle(probe)[prop]
  }
  const palette: Palette = {
    bg: read('var(--surface)', 'backgroundColor'),
    text: read('var(--text)'),
    muted: read('var(--text-2)'),
    link: read('var(--a-text)'),
    rule: read('var(--border-strong)'),
    scheme: 'light',
  }
  probe.remove()
  const [r = 255, g = 255, b = 255] = (palette.bg.match(/[\d.]+/g) || []).map(
    Number,
  )
  palette.scheme = 0.2126 * r + 0.7152 * g + 0.0722 * b < 128 ? 'dark' : 'light'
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
