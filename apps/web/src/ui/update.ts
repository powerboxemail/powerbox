import { useEffect } from 'react'
import { BUILD } from '../build'
import { toast } from './toast'

const EVERY = 5 * 60_000

/**
 * Tells a tab that was open across a deploy that a newer powerbox is live.
 * A tab opened after the deploy already runs that build, so it never asks.
 */
export function useUpdateCheck() {
  useEffect(() => {
    // The dev server reloads modules itself.
    if (import.meta.env.DEV) return
    let shown = BUILD
    let last = 0
    const offer = () =>
      toast({
        id: 'update',
        title: 'powerbox has been updated',
        description: 'Refresh to use the latest version.',
        duration: Infinity,
        action: { label: 'Refresh', onAction: () => location.reload() },
      })
    const check = async () => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - last < 30_000) return
      last = Date.now()
      try {
        const res = await fetch('/api/version', { cache: 'no-store' })
        const { build } = (await res.json()) as { build?: number }
        // Newer only: during a rollout a request can still reach the old one.
        if (typeof build === 'number' && build > shown) {
          shown = build
          offer()
        }
      } catch {}
    }
    // A route's code that went away with the old deploy can't load anymore.
    const stale = () => {
      shown = Infinity
      offer()
    }
    const timer = setInterval(check, EVERY)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    window.addEventListener('vite:preloadError', stale)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
      window.removeEventListener('vite:preloadError', stale)
    }
  }, [])
}
