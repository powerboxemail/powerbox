import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { Login } from '../Login'
import { loadSession } from '../ui/data'

/**
 * Where to go after signing in: a page in Powerbox only. Anything else,
 * like another site or a protocol-relative //host, falls back to the inbox.
 */
export const safeNext = (value: unknown) =>
  typeof value === 'string' &&
  value.startsWith('/') &&
  !value.startsWith('//') &&
  !value.startsWith('/\\') &&
  !value.startsWith('/login')
    ? value
    : undefined

export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): { next?: string } => ({
    next: safeNext(search.next),
  }),
  component: LoginRoute,
})

function LoginRoute() {
  const navigate = useNavigate()
  const { next } = Route.useSearch()
  // Back to the page that asked you to sign in, or the inbox.
  const open = () =>
    next
      ? navigate({ href: next, replace: true })
      : navigate({ to: '/mail/$folder', params: { folder: 'inbox' } })
  useEffect(() => {
    loadSession().then(
      (s) => s && open(),
      () => {},
    )
  }, [])
  return (
    <Login
      after={async () => {
        await loadSession(true)
        await open()
      }}
    />
  )
}
