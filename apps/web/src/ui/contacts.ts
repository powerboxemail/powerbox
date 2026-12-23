import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import type { Contact } from '../model'

const STALE_MS = 5 * 60_000
let known: Contact[] = []
let loading: Promise<Contact[]> | null = null
let loadedAt = 0

function load() {
  if (loading) return loading
  if (Date.now() - loadedAt < STALE_MS) return Promise.resolve(known)
  loading = api<{ items: Contact[] }>('contacts')
    .then((res) => {
      known = res.items
      loadedAt = Date.now()
      return known
    })
    // Suggestions only help; addresses can always be typed.
    .catch(() => known)
    .finally(() => (loading = null))
  return loading
}

/** Everyone this workspace writes with, kept between drafts so they're there at once. */
export function useContacts() {
  const [contacts, setContacts] = useState(known)
  useEffect(() => {
    let live = true
    void load().then((next) => live && setContacts(next))
    return () => {
      live = false
    }
  }, [])
  return contacts
}

/** Mail just went out, perhaps to someone new: ask again with the next draft. */
export const contactsChanged = () => {
  loadedAt = 0
}
