import { createFileRoute } from '@tanstack/react-router'
import { AuthorizeDevice } from '../ui/authorize'

type AuthorizeSearch = {
  client_id?: string
  device_name?: string
  redirect_uri?: string
  code_challenge?: string
  state?: string
}

export const Route = createFileRoute('/_app/authorize')({
  validateSearch: (s: Record<string, unknown>): AuthorizeSearch => ({
    client_id: typeof s.client_id === 'string' ? s.client_id : undefined,
    device_name: typeof s.device_name === 'string' ? s.device_name : undefined,
    redirect_uri:
      typeof s.redirect_uri === 'string' ? s.redirect_uri : undefined,
    code_challenge:
      typeof s.code_challenge === 'string' ? s.code_challenge : undefined,
    state: typeof s.state === 'string' ? s.state : undefined,
  }),
  component: AuthorizeRoute,
})

function AuthorizeRoute() {
  const { session } = Route.useRouteContext()
  const search = Route.useSearch()
  return (
    <AuthorizeDevice
      email={session.email}
      params={{
        clientId: search.client_id ?? '',
        deviceName: search.device_name ?? 'Powerbox Desktop',
        redirectUri: search.redirect_uri ?? '',
        codeChallenge: search.code_challenge ?? '',
        state: search.state,
      }}
    />
  )
}
