import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { Login } from '../Login'
import { loadSession } from '../ui/data'

export const Route = createFileRoute('/login')({ component: LoginRoute })

function LoginRoute() {
  const navigate = useNavigate()
  const open = () =>
    navigate({ to: '/mail/$folder', params: { folder: 'inbox' } })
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
