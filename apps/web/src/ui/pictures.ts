import { useSyncExternalStore } from 'react'

type Ids = Readonly<Record<string, string>>

/** Pictures chosen in this workspace, from the session (see server/pictures.ts). */
const none: Ids = {}
let ids = none
const listeners = new Set<() => void>()

export function showPictures(next: Ids = none) {
  ids = next
  for (const listener of listeners) listener()
}

/** Each chosen picture's id, by lowercase address. */
export const usePictures = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => ids,
    () => none,
  )
