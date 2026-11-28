import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

/** Set by the server (server/csp.ts); the browser reads TanStack's meta tag. */
const nonce = () =>
  (
    globalThis as { __powerboxNonce?: () => string | undefined }
  ).__powerboxNonce?.()

export function getRouter() {
  return createRouter({
    routeTree,
    ssr: { nonce: nonce() },
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadDelay: 30,
    defaultPreloadStaleTime: 30_000,
    defaultPendingMs: 150,
    defaultPendingMinMs: 200,
  })
}
declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
