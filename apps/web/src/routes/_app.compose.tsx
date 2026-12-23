import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { compose, composeNew } from '../ui/compose-store'
import { toast } from '../ui/toast'

type ComposeSearch = {
  parent?: string
  from?: string
  to?: string
  subject?: string
}
const text = (value: unknown) =>
  typeof value === 'string' && value ? value.slice(0, 500) : undefined

/**
 * Deep link for composing (mailto handlers, old bookmarks): opens a draft in
 * the compose dock, then returns to the mailbox.
 */
export const Route = createFileRoute('/_app/compose')({
  validateSearch: (s: Record<string, unknown>): ComposeSearch => ({
    parent: text(s.parent),
    from: text(s.from),
    to: text(s.to),
    subject: text(s.subject),
  }),
  component: ComposeLink,
})

function ComposeLink() {
  const search = Route.useSearch()
  const { session } = Route.useRouteContext()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    const { parent } = search
    const opened = parent
      ? compose({ ...search, parent })
      : Promise.resolve(composeNew(session, search))
    void opened
      .catch((e) => toast((e as Error).message, { type: 'error' }))
      .finally(() => {
        if (router.history.canGoBack()) router.history.back()
        else
          void navigate({
            to: '/mail/$folder',
            params: { folder: 'inbox' },
            replace: true,
          })
      })
  }, [search, session, router, navigate])
  return null
}
