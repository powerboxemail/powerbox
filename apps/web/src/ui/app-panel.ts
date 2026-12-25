import { useCallback, useEffect, useRef, useState } from 'react'
import type { PanelGroup, Tone } from '../apps-model'
import { api } from '../mail-api'
import { onAppChanged } from './app-widgets'

const TONES = ['danger', 'warning', 'info', 'success'] as const

/** The most urgent tone among an app's cards. */
export const toneOf = (g: PanelGroup): Tone =>
  g.error
    ? 'warning'
    : (TONES.find((t) => g.cards.some((c) => (c.tone ?? 'info') === t)) ??
      'info')

/** An app with nothing to report on this message. */
export const isQuiet = (g: PanelGroup) =>
  !g.error && g.cards.every((c) => c.quiet)

/** What needs a look first, then the rest, then what's quiet. */
const rank = (g: PanelGroup) =>
  isQuiet(g) ? 9 : ['danger', 'warning'].indexOf(toneOf(g)) + 1 || 3

export const byUrgency = (groups: PanelGroup[]) =>
  [...groups].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))

// The side panel and a floating widget can ask about the same message.
const asking = new Map<string, Promise<PanelGroup[]>>()
function ask(message: string) {
  const already = asking.get(message)
  if (already) return already
  const work = api<{ items: PanelGroup[] }>(
    'app/panel?' + new URLSearchParams({ message }),
  )
    .then(({ items }) => byUrgency(items))
    .finally(() => asking.delete(message))
  asking.set(message, work)
  return work
}

/**
 * What apps say about a message. Going back to one already asked about shows
 * what it said while asking again. `version` changes when the mail does.
 */
export function useAppPanel(message: string | null, version: unknown = 0) {
  const kept = useRef(new Map<string, PanelGroup[]>())
  const [, redraw] = useState(0)
  const [failed, setFailed] = useState(false)
  const latest = useRef(message)
  latest.current = message
  const load = useCallback(async () => {
    if (!message) return
    try {
      kept.current.set(message, await ask(message))
      if (latest.current === message) setFailed(false)
    } catch {
      if (latest.current === message) setFailed(!kept.current.has(message))
    }
    redraw((n) => n + 1)
  }, [message])
  useEffect(() => {
    setFailed(false)
    void load()
  }, [load, version])
  useEffect(() => onAppChanged(() => void load()), [load])
  return {
    /** Null until it's known. */
    groups: message ? (kept.current.get(message) ?? null) : [],
    failed,
    reload: load,
  }
}
