import { Button } from '@ui-sdk/react/button'
import { Laptop, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { api } from '../mail-api'

export type AuthorizeParams = {
  clientId: string
  deviceName: string
  redirectUri: string
  codeChallenge: string
  state?: string
}

export function isAllowedRedirect(uri: string): boolean {
  if (uri === 'urn:ietf:wg:oauth:2.0:oob') return true
  try {
    const u = new URL(uri)
    if (u.protocol === 'powerbox:') return true
    if (
      u.protocol === 'http:' &&
      (u.hostname === '127.0.0.1' ||
        u.hostname === 'localhost' ||
        u.hostname === '[::1]')
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

export function AuthorizeDevice({
  email,
  params,
  approveRequest = (body) =>
    api<{ code: string; expiresAt: number }>('v1/auth/authorize', body),
  onRedirect = (url) => {
    window.location.assign(url)
  },
  onCancel = () => {
    window.history.back()
  },
}: {
  email: string
  params: AuthorizeParams
  approveRequest?: (body: {
    clientId: string
    deviceName: string
    redirectUri: string
    codeChallenge: string
    codeChallengeMethod: 'S256'
  }) => Promise<{ code: string; expiresAt: number }>
  onRedirect?: (url: string) => void
  onCancel?: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [oobCode, setOobCode] = useState<string | null>(null)

  const valid =
    !!params.clientId &&
    !!params.deviceName &&
    params.codeChallenge.length >= 43 &&
    isAllowedRedirect(params.redirectUri)

  const approve = async () => {
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      const { code } = await approveRequest({
        clientId: params.clientId,
        deviceName: params.deviceName,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        codeChallengeMethod: 'S256',
      })
      if (params.redirectUri === 'urn:ietf:wg:oauth:2.0:oob') {
        setOobCode(code)
        return
      }
      const target = new URL(params.redirectUri)
      target.searchParams.set('code', code)
      if (params.state) target.searchParams.set('state', params.state)
      onRedirect(target.toString())
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <h1>Authorize device</h1>
        </div>
      </header>
      <div className="settingsBody">
        <section className="card">
          <h2>
            <Laptop size={18} aria-hidden="true" />{' '}
            {params.deviceName || 'Unnamed app'}
          </h2>
          {!valid ? (
            <p className="error" role="alert">
              This sign-in request is missing a valid PKCE challenge or redirect
              address.
            </p>
          ) : oobCode ? (
            <div className="notice" role="status">
              <p>
                Paste this one-time code into {params.deviceName}:{' '}
                <code>{oobCode}</code>
              </p>
            </div>
          ) : (
            <>
              <p className="hint">
                <b>{params.clientId}</b> wants to sign in to your workspace as{' '}
                <b>{email}</b>.
              </p>
              <p className="hint">
                <ShieldCheck size={15} aria-hidden="true" /> It will be able to
                sync, search, organize, and send mail. You can revoke it anytime
                under Settings → Connected devices.
              </p>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <div className="cardActions">
                <Button className="ghost" disabled={busy} onClick={onCancel}>
                  Cancel
                </Button>
                <Button
                  className="primary"
                  disabled={busy}
                  onClick={() => void approve()}
                >
                  {busy ? 'Approving…' : 'Approve device'}
                </Button>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
