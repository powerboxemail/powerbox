import start from '@tanstack/react-start/server-entry'
import { api } from './server/api'
import { newNonce, pagePolicy, withNonce } from './server/csp'
import { receive } from './server/mail'

export default {
  async fetch(request: Request, env: Env) {
    if (new URL(request.url).pathname.startsWith('/api/'))
      return api(request, env)
    const nonce = newNonce()
    const response = await withNonce(nonce, () => start.fetch(request))
    const result = new Response(response.body, response)
    result.headers.set('Referrer-Policy', 'no-referrer')
    result.headers.set('X-Frame-Options', 'DENY')
    result.headers.set('X-Content-Type-Options', 'nosniff')
    result.headers.set(
      'Content-Security-Policy',
      // Vite's dev server injects un-nonced scripts (HMR, React refresh).
      import.meta.env.DEV
        ? "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
        : pagePolicy(nonce),
    )
    return result
  },
  email: receive,
} satisfies ExportedHandler<Env>
