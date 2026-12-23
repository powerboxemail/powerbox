import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Setup } from '../Login'
import { loadSession } from '../ui/data'

/** First-time setup: open it by address. It closes once the owner exists. */
export const Route = createFileRoute('/setup')({ component: SetupRoute })

function SetupRoute() {
  const navigate = useNavigate()
  return (
    <Setup
      after={async () => {
        await loadSession(true)
        await navigate({ to: '/mail/$folder', params: { folder: 'inbox' } })
      }}
    />
  )
}
