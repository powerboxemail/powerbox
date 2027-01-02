import { useSyncExternalStore } from 'react'
import { toast } from './toast'

/** A widget that follows the open message instead of one the app lists. */
export const MESSAGE = '@message'
export const MOST = 3

/** Where a floating widget is: an edge, and how far down it from 0 to 1. */
export type Float = {
  app: string
  widget: string
  side: 'left' | 'right'
  y: number
  min: boolean
}

// Where something floats depends on the screen, so each browser has its own.
const KEY = 'powerbox.floats'
const NONE: Float[] = []

export function parseFloats(text: string | null): Float[] {
  try {
    const list = JSON.parse(text ?? '[]') as Partial<Float>[]
    return list
      .filter(
        (f) =>
          typeof f?.app === 'string' &&
          typeof f.widget === 'string' &&
          (f.side === 'left' || f.side === 'right') &&
          Number.isFinite(f.y),
      )
      .slice(0, MOST)
      .map((f) => ({
        app: f.app!,
        widget: f.widget!,
        side: f.side!,
        y: Math.min(1, Math.max(0, f.y!)),
        min: !!f.min,
      }))
  } catch {
    return []
  }
}

const read = () => {
  try {
    return parseFloats(localStorage.getItem(KEY))
  } catch {
    return []
  }
}

let floats = typeof localStorage === 'undefined' ? NONE : read()
const listeners = new Set<() => void>()

function set(next: Float[]) {
  floats = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Private mode: they last until reload.
  }
  for (const l of listeners) l()
}

const same = (app: string, widget: string) => (f: Float) =>
  f.app === app && f.widget === widget

/** Keeps a widget on screen. False when there's no room for another. */
export function float(app: string, widget: string) {
  if (floats.some(same(app, widget))) {
    change(app, widget, { min: false })
    return true
  }
  if (floats.length >= MOST) {
    toast(`Up to ${MOST} widgets can float. Close one first.`, {
      type: 'error',
    })
    return false
  }
  // The newest starts at the bottom right; the rest move up for it.
  set([...floats, { app, widget, side: 'right', y: 1, min: false }])
  return true
}

export const unfloat = (app: string, widget: string) =>
  set(floats.filter((f) => !same(app, widget)(f)))

export const change = (app: string, widget: string, to: Partial<Float>) =>
  set(floats.map((f) => (same(app, widget)(f) ? { ...f, ...to } : f)))

export const useFloats = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => floats,
    () => NONE,
  )

export type Area = { top: number; bottom: number }
const GAP = 12

/**
 * How far down each widget goes, so ones on the same edge don't cover each
 * other. Each stays as near its own place as the others allow. Ones that
 * can't all fit overlap at the top.
 */
export function stack(
  items: { key: string; side: 'left' | 'right'; y: number; height: number }[],
  area: Area,
) {
  const tops: Record<string, number> = {}
  for (const side of ['left', 'right'] as const) {
    const column = items
      .map((item, i) => ({ ...item, i }))
      .filter((item) => item.side === side)
      .sort((a, b) => a.y - b.y || a.i - b.i)
    let free = area.top
    for (const item of column) {
      const room = Math.max(0, area.bottom - area.top - item.height)
      tops[item.key] = Math.max(free, area.top + item.y * room)
      free = tops[item.key] + item.height + GAP
    }
    let end = area.bottom
    for (const item of column.reverse()) {
      tops[item.key] = Math.max(
        area.top,
        Math.min(tops[item.key], end - item.height),
      )
      end = tops[item.key] - GAP
    }
  }
  return tops
}

/** The place on its edge for something dropped with its top at `top`. */
export const placeAt = (top: number, height: number, area: Area) => {
  const room = area.bottom - area.top - height
  return room <= 0 ? 0 : Math.min(1, Math.max(0, (top - area.top) / room))
}

/** What the reader shows beside the message, which floats keep clear of. */
let beside = { message: null as string | null, width: 0 }
const besideListeners = new Set<() => void>()
export function setBeside(next: typeof beside) {
  if (next.message === beside.message && next.width === beside.width) return
  beside = next
  for (const l of besideListeners) l()
}
const NOTHING = beside
export const useBeside = () =>
  useSyncExternalStore(
    (l) => {
      besideListeners.add(l)
      return () => besideListeners.delete(l)
    },
    () => beside,
    () => NOTHING,
  )
