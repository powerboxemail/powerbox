import { useSyncExternalStore } from 'react'
import type { AppPlaces } from '../apps-model'
import { api } from '../mail-api'

const EMPTY: AppPlaces = { sidebar: [], side: [] }
let places: AppPlaces = EMPTY
const listeners = new Set<() => void>()

function set(next: AppPlaces) {
  places = next
  for (const l of listeners) l()
}

/** Asks the server where you show apps, and for the numbers beside them. */
export const refreshPlaces = () =>
  api<AppPlaces>('app/places').then(set, () => {})

/** Shows an app in a place, or takes it out. Only you see the change. */
export async function setPlace(
  id: string,
  place: 'sidebar' | 'side',
  shown: boolean,
) {
  set(await api<AppPlaces>('app/places', { id, place, shown }))
}

export function usePlaces() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => places,
    () => EMPTY,
  )
}
