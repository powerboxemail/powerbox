import {
  createFileRoute,
  Link,
  useRouter,
  redirect,
} from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  ArrowLeft,
  Cloud,
  Inbox,
  Plus,
  Search,
  Send,
  ShieldCheck,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { DomainDetail } from '../model'
import { api } from '../mail-api'
import { loadSession } from '../ui/data'

export const Route = createFileRoute('/_app/settings/domains/new')({
  // Only admins change the workspace's setup; the server refuses others too.
  beforeLoad: ({ context }) => {
    if (!context.session.admin)
      throw redirect({
        to: '/settings/$section',
        params: { section: 'domains' },
      })
  },
  validateSearch: (search: Record<string, unknown>): { account?: string } =>
    typeof search.account === 'string' && search.account
      ? { account: search.account }
      : {},
  component: ConnectDomain,
})

function ConnectDomain() {
  const { session } = Route.useRouteContext()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const search = Route.useSearch()
  const [account, setAccount] = useState(
    session.accounts.some((a) => a.id === search.account)
      ? search.account!
      : // Prefer an account powerbox can set up automatically.
        ((
          session.accounts.find((a) => a.home && a.automated) ??
          session.accounts.find((a) => !a.home && a.automated) ??
          session.accounts[0]
        )?.id ?? 'home'),
  )
  const [zones, setZones] = useState<string[]>([])
  useEffect(() => {
    let live = true
    setZones([])
    if (!session.accounts.some((a) => a.id === account)) return
    api<{ zones: string[] }>(
      'account/zones?' + new URLSearchParams({ id: account }),
    )
      .then((r) => live && setZones(r.zones))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [account])
  const chosen =
    session.accounts.find((a) => a.id === account) ?? session.accounts[0]
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <div className="settingsPage">
      <header className="paneHeader">
        <div className="paneTitle">
          <Link
            to="/settings/$section"
            params={{ section: 'domains' }}
            className="button ghost icon"
            aria-label="Back"
          >
            <ArrowLeft size={20} />
          </Link>
          <h1>Connect a domain</h1>
        </div>
      </header>
      <div className="settingsBody">
        {!session.accounts.length ? (
          <section className="card">
            <div className="empty compact">
              <span className="emptyIcon">
                <Cloud size={26} />
              </span>
              <h2>Add your Cloudflare account first</h2>
              <p>
                A domain connects through the Cloudflare account it’s on.
                powerbox runs a small relay Worker there that passes mail to and
                from powerbox.
              </p>
              <Link to="/settings/accounts/new" className="button primary">
                <Plus size={16} />
                <span>Add Cloudflare account</span>
              </Link>
            </div>
          </section>
        ) : (
          <>
            <section className="card">
              <form
                className="connectForm"
                onSubmit={async (e) => {
                  e.preventDefault()
                  setBusy(true)
                  setError('')
                  try {
                    const domain = name.trim().toLowerCase().replace(/^@/, '')
                    const detail = await api<DomainDetail>('domain', {
                      name: domain,
                      account,
                    })
                    await loadSession(true)
                    await router.invalidate()
                    await navigate({
                      to: '/settings/domains/$domain',
                      params: { domain: detail.name },
                    })
                  } catch (err) {
                    setError((err as Error).message)
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                <Field>
                  <FieldLabel>Domain or subdomain</FieldLabel>
                  <Input
                    value={name}
                    onValueChange={setName}
                    placeholder="example.com or mail.example.com"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    list="account-zones"
                    required
                  />
                  <datalist id="account-zones">
                    {zones.map((z) => (
                      <option key={z} value={z} />
                    ))}
                  </datalist>
                  <FieldDescription>
                    It must be a zone, or inside a zone, on the Cloudflare
                    account below.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel>Cloudflare account</FieldLabel>
                  <select
                    value={account}
                    onChange={(e) => setAccount(e.target.value)}
                    aria-label="Cloudflare account"
                  >
                    {session.accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                        {a.home ? ' (powerbox runs here)' : ''}
                      </option>
                    ))}
                  </select>
                  <FieldDescription>
                    {chosen && !chosen.home && chosen.state !== 'ready' ? (
                      <>
                        The {chosen.label} relay isn’t connected yet. You can
                        add the domain now and{' '}
                        <Link
                          to="/settings/accounts/$account"
                          params={{ account: chosen.id }}
                        >
                          finish the relay
                        </Link>{' '}
                        later.
                      </>
                    ) : (
                      <>
                        Domain on another account?{' '}
                        <Link to="/settings/accounts/new">
                          Add that account
                        </Link>
                        .
                      </>
                    )}
                  </FieldDescription>
                </Field>
                {error && (
                  <p className="error" role="alert">
                    {error}
                  </p>
                )}
                <Button type="submit" className="primary large" disabled={busy}>
                  {busy ? 'Checking…' : 'Connect domain'}
                </Button>
              </form>
            </section>
            <section className="card">
              <h2>What happens next</h2>
              <ol className="steps">
                <li>
                  <Search size={18} />
                  <span>
                    <b>Find and check</b>
                    {chosen?.automated
                      ? 'powerbox finds the Cloudflare zone and checks its DNS.'
                      : 'powerbox checks the domain’s public DNS records.'}
                  </span>
                </li>
                <li>
                  <Inbox size={18} />
                  <span>
                    <b>Receive</b>
                    Turn on Email Routing and choose addresses or a catch-all.
                  </span>
                </li>
                <li>
                  <Send size={18} />
                  <span>
                    <b>Send</b>
                    Enable Cloudflare Email Sending so replies come from your
                    domain.
                  </span>
                </li>
                <li>
                  <ShieldCheck size={18} />
                  <span>
                    <b>Protect</b>
                    Add DMARC and TLS reporting so others trust your mail.
                  </span>
                </li>
              </ol>
              {chosen && !chosen.automated && (
                <p className="notice warn">
                  Manual mode: powerbox shows the DNS records and you add them
                  in Cloudflare.{' '}
                  {chosen.home ? (
                    <>
                      Set the <code>CF_API_TOKEN</code> Worker secret to
                      configure domains automatically.
                    </>
                  ) : (
                    <>Add an API token on the account page to automate it.</>
                  )}
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
