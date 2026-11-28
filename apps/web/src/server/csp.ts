import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Content Security Policy for Powerbox's own pages. Scripts run only if they
 * carry this request's nonce (TanStack's hydration scripts and ui-sdk's
 * preferences script do); anything they load is trusted through
 * 'strict-dynamic'. So injected markup can never run script, even if it
 * reached the page.
 *
 * Message frames are srcdoc iframes and inherit this policy on top of their
 * own, so img-src, style-src and font-src must also allow what sanitized mail
 * uses: same-origin and data: images, inline styles, data: fonts.
 */
export function pagePolicy(nonce: string) {
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}' 'strict-dynamic' 'self'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

export const newNonce = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes))
}

const nonces = new AsyncLocalStorage<string>()

/** Runs `fn` with `nonce` available to the router being rendered. */
export const withNonce = <T>(nonce: string, fn: () => T) =>
  nonces.run(nonce, fn)

// The router module is shared with the browser bundle, so it can't import
// node:async_hooks. It reads the current nonce through this hook instead.
;(
  globalThis as { __powerboxNonce?: () => string | undefined }
).__powerboxNonce = () => nonces.getStore()
