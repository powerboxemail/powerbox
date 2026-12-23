import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Mail } from '../model'

/** How long a new message is on screen before it stops standing out. */
const SEEN_SECONDS = 10

type Item = Pick<Mail, 'id' | 'unread' | 'outgoing' | 'folder' | 'sent_by'>

/** What's open when a conversation opens: what you haven't read, and the newest. */
export const openAtFirst = (items: Item[]) =>
  new Set([
    ...items.filter((m) => m.unread).map((m) => m.id),
    ...(items[0] ? [items[0].id] : []),
  ])

/** Whether a message is news to you, rather than one you just sent. */
export function isNews(m: Item, me: string) {
  if (!m.outgoing && m.folder !== 'sent' && m.folder !== 'outbox') return true
  return !!m.sent_by && m.sent_by.toLowerCase() !== me.toLowerCase()
}

/**
 * Which messages of a conversation are open, and which arrived while you were
 * looking at it. Whatever you had open stays open; each arrival opens too and
 * is marked new until you act on it, or it's been in view for a while.
 *
 * `items` is the newest page, newest first; `known` is every message shown.
 */
export function useArrivals(
  items: Item[],
  known: Item[],
  me: string,
  /** When `items` were loaded. */
  loaded: number,
) {
  const reader = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(() => openAtFirst(items))
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set())
  // Arrivals that haven't been on screen yet.
  const [unmet, setUnmet] = useState<ReadonlySet<string>>(new Set())
  // A conversation opened from cache first shows what it had. What the load
  // behind it brings is still part of opening it, until you touch something.
  const [cached] = useState(loaded)
  const [opening, setOpening] = useState(() => Date.now() - loaded > 1000)
  const [last, setLast] = useState(items)
  const [ids, setIds] = useState(() => new Set(known.map((m) => m.id)))
  if (items !== last) {
    setLast(items)
    const arrived = items.filter((m) => !ids.has(m.id))
    if (arrived.length) {
      setIds(new Set([...ids, ...arrived.map((m) => m.id)]))
      setExpanded(
        opening
          ? openAtFirst(items)
          : new Set([...expanded, ...arrived.map((m) => m.id)]),
      )
      const news = arrived.filter((m) => isNews(m, me)).map((m) => m.id)
      if (news.length) {
        setFresh(new Set([...fresh, ...news]))
        setUnmet(new Set([...unmet, ...news]))
      }
    }
  }
  if (opening && loaded !== cached) setOpening(false)
  useEffect(() => {
    // Nothing was loading behind it, or it's slow: they're reading by now.
    const timer = setTimeout(() => setOpening(false), 3000)
    return () => clearTimeout(timer)
  }, [])

  const settle = (id: string) => {
    const without = (set: ReadonlySet<string>) => {
      if (!set.has(id)) return set
      const next = new Set(set)
      next.delete(id)
      return next
    }
    setFresh(without)
    setUnmet(without)
  }

  // In a long conversation the open message can start below the fold.
  useLayoutEffect(() => {
    const el = reader.current
    const first = el?.querySelector<HTMLElement>('[data-message][data-open]')
    if (!el || !first) return
    const top =
      first.getBoundingClientRect().top - el.getBoundingClientRect().top
    // Leaves the message before it in view, for context.
    if (top > el.clientHeight * 0.6) el.scrollTop += top - 150
  }, [])

  useEffect(() => {
    const el = reader.current
    if (!el || !fresh.size) return
    const seconds = new Map<string, number>()
    const inView = new Set<string>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.message!
          if (entry.isIntersecting) inView.add(id)
          else inView.delete(id)
        }
        setUnmet((set) => {
          const next = new Set([...set].filter((id) => !inView.has(id)))
          return next.size === set.size ? set : next
        })
      },
      // Not counting what's behind the reply bar.
      { root: el, rootMargin: '-60px 0px -110px 0px' },
    )
    for (const slot of el.querySelectorAll<HTMLElement>('[data-message]'))
      if (fresh.has(slot.dataset.message!)) observer.observe(slot)
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return
      for (const id of inView) {
        const n = (seconds.get(id) ?? 0) + 1
        seconds.set(id, n)
        if (n >= SEEN_SECONDS) settle(id)
      }
    }, 1000)
    return () => {
      observer.disconnect()
      clearInterval(timer)
    }
  }, [fresh])

  return {
    reader,
    expanded,
    fresh,
    unmet,
    /** Messages loaded from further back are known, not new. */
    know: (older: Item[]) =>
      setIds((set) => new Set([...set, ...older.map((m) => m.id)])),
    settle,
    setExpanded: (next: Set<string>) => {
      setOpening(false)
      setExpanded(next)
    },
    toggle: (id: string) => {
      setOpening(false)
      settle(id)
      setExpanded((e) => {
        const next = new Set(e)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    },
    show: (id: string) => {
      const slot = [
        ...(reader.current?.querySelectorAll<HTMLElement>('[data-message]') ??
          []),
      ].find((s) => s.dataset.message === id)
      slot?.scrollIntoView({
        block: 'start',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
      })
      slot
        ?.querySelector<HTMLElement>('.messageToggle')
        ?.focus({ preventScroll: true })
    },
  }
}
