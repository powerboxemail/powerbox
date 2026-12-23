import { createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'
import { NotFound, RouteError } from './ui/route-error'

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
    // A page that fails shows its error in place; the app around it stays.
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: NotFound,
  })
}
declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
