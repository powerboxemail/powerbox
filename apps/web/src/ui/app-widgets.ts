import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { AppHome } from '../apps-model'
import { api } from '../mail-api'

/** An app and one of its widgets, like `receipts/due`. */
export const widgetKey = (app: string, widget: string) => app + '/' + widget
export const splitKey = (key: string): [app: string, widget: string] => {
  const at = key.indexOf('/')
  return [key.slice(0, at), key.slice(at + 1)]
}

// What each widget showed last, so it's there at once on the next screen,
// and the same widget on Home and floating never disagrees with itself.
const kept = new Map<string, AppHome>()
const asking = new Map<string, Promise<void>>()
const watching = new Map<string, Set<() => void>>()

function load(key: string, fresh = false): Promise<void> {
  const already = asking.get(key)
  // What's on its way may be from before the change: ask once more after it.
  if (already) return fresh ? already.then(() => load(key)) : already
  const [id, widget] = splitKey(key)
  const work = api<AppHome>('app/widget?' + new URLSearchParams({ id, widget }))
    .then(
      (home) => kept.set(key, home),
      (e) =>
        // Offline for a moment: what it showed is better than an error.
        kept.get(key)?.cards.length ||
        kept.set(key, { cards: [], links: {}, error: (e as Error).message }),
    )
    .then(() => {
      asking.delete(key)
      for (const l of watching.get(key) ?? []) l()
    })
  asking.set(key, work)
  return work
}

const others = new Set<(app: string) => void>()

/** An app did something: whatever shows it now may be out of date. */
export async function appChanged(app: string) {
  for (const l of others) l(app)
  await Promise.all(
    [...watching.keys()]
      .filter((key) => splitKey(key)[0] === app)
      .map((key) => load(key, true)),
  )
}

/** Runs `then` after an app did something from anywhere on the screen. */
export function onAppChanged(then: (app: string) => void) {
  others.add(then)
  return () => void others.delete(then)
}

let last = 0
/** New mail or another tab may have changed any widget on screen. */
export function refreshWidgets(now = Date.now()) {
  if (now - last < 10_000) return
  last = now
  for (const key of watching.keys()) void load(key)
}

export function reloadAllWidgets() {
  last = Date.now()
  return Promise.all([...watching.keys()].map((key) => load(key, true)))
}

/** What a widget shows. Null until it's known. */
export function useWidget(app: string, widget: string) {
  const key = widgetKey(app, widget)
  const subscribe = useCallback(
    (l: () => void) => {
      const set = watching.get(key) ?? new Set()
      watching.set(key, set.add(l))
      return () => {
        set.delete(l)
        if (!set.size) watching.delete(key)
      }
    },
    [key],
  )
  useEffect(() => {
    void load(key)
  }, [key])
  return {
    home: useSyncExternalStore(
      subscribe,
      () => kept.get(key) ?? null,
      () => null,
    ),
    reload: useCallback(() => load(key, true), [key]),
  }
}
