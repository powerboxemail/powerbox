import { useSyncExternalStore } from 'react'
import type { AppPlaces, HomeWidget } from '../apps-model'
import { api } from '../mail-api'

const EMPTY: AppPlaces = {
  sidebar: [],
  side: [],
  inbox: [],
  compose: [],
  widgets: [],
  home: [],
}
let places: AppPlaces = EMPTY
let known = false
/** Changes on their way; an answer from before them is out of date. */
let changes = 0
const listeners = new Set<() => void>()

function set(next: AppPlaces) {
  places = next
  known = true
  for (const l of listeners) l()
}

/** Asks the server where you show apps, and for the numbers beside them. */
export const refreshPlaces = () => {
  const at = changes
  return api<AppPlaces>('app/places').then(
    (next) => at === changes && set(next),
    () => {},
  )
}

async function change(path: string, body: object, now?: AppPlaces) {
  const at = ++changes
  if (now) set(now)
  try {
    const next = await api<AppPlaces>(path, body)
    if (at === changes) set(next)
  } catch (e) {
    if (at === changes) void refreshPlaces()
    throw e
  }
}

/** Places an app shows in, besides Home. */
export type Place = 'sidebar' | 'side' | 'inbox' | 'compose'

/** Shows an app in a place, or takes it out. Only you see the change. */
export const setPlace = (id: string, place: Place, shown: boolean) =>
  change('app/places', { id, place, shown })

/** Puts a widget at the end of your Home, or takes it away. */
export const setOnHome = (id: string, widget: string, shown: boolean) =>
  change(
    'app/on-home',
    { id, widget, shown },
    shown
      ? undefined
      : {
          ...places,
          home: places.home.filter((h) => h.app !== id || h.widget !== widget),
        },
  )

/** Saves the order and sizes of your Home. */
export const arrangeHome = (home: HomeWidget[]) =>
  change('app/arrange', { items: home }, { ...places, home })

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const usePlaces = () =>
  useSyncExternalStore(
    subscribe,
    () => places,
    () => EMPTY,
  )

/** Whether the server has said where things go yet. */
export const usePlacesKnown = () =>
  useSyncExternalStore(
    subscribe,
    () => known,
    () => false,
  )
