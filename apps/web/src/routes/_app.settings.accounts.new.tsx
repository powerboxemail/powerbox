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
  Check,
  Cloud,
  ExternalLink,
  KeyRound,
  Rocket,
  ShieldCheck,
  Terminal,
} from 'lucide-react'
import { useState } from 'react'
import type { AccountDetail, CloudflareAccountChoice } from '../model'
import { api } from '../mail-api'
import { loadSession } from '../ui/data'
import { toast } from '../ui/toast'

export const Route = createFileRoute('/_app/settings/accounts/new')({
  // Only admins change the workspace's setup; the server refuses others too.
  beforeLoad: ({ context }) => {
    if (!context.session.admin)
      throw redirect({
        to: '/settings/$section',
        params: { section: 'domains' },
      })
  },
  component: AddAccount,
})

const permissions = [
  ['Account', 'Workers Scripts', 'Edit', 'deploys the relay'],
  ['Account', 'Account Settings', 'Read', 'lists the account'],
  ['Zone', 'Zone', 'Read', 'finds your domains'],
  ['Zone', 'Email Routing Rules', 'Edit', 'routes addresses'],
  ['Zone', 'DNS', 'Edit', 'adds mail records'],
  ['Account', 'Email Sending', 'Edit', 'turns on sending'],
] as const

function AddAccount() {
  const router = useRouter()
  const navigate = Route.useNavigate()
  const [manual, setManual] = useState(false)
  const [token, setToken] = useState('')
  const [choices, setChoices] = useState<CloudflareAccountChoice[] | null>(null)
  const [picked, setPicked] = useState<CloudflareAccountChoice | null>(null)
  const [label, setLabel] = useState('')
  const [worker, setWorker] = useState('powerbox-relay')
  const [fallback, setFallback] = useState('')
  const [subdomain, setSubdomain] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  const pick = (choice: CloudflareAccountChoice) => {
    setPicked(choice)
    setLabel(choice.name.slice(0, 60))
  }
  const finish = async (detail: AccountDetail) => {
    await loadSession(true)
    await router.invalidate()
    if (detail.notice)
      toast(detail.notice, { type: detail.home ? 'success' : 'error' })
    else toast(detail.label + ' connected', { type: 'success' })
    await navigate({
      to: '/settings/accounts/$account',
      params: { account: detail.id },
    })
  }
  const submit = async (key: string, work: () => Promise<void>) => {
    setBusy(key)
    setError('')
    try {
      await work()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy('')
    }
  }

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
          <h1>Add a Cloudflare account</h1>
        </div>
      </header>
      <div className="settingsBody">
        {manual ? (
          <section className="card">
            <h2>
              <Terminal size={18} /> Deploy the relay yourself
            </h2>
            <p className="hint">
              powerbox stores no API token for this account. You deploy the
              relay with Wrangler and paste its URL, and add DNS records by
              hand.
            </p>
            <form
              className="connectForm"
              onSubmit={(e) => {
                e.preventDefault()
                void submit('manual', async () =>
                  finish(
                    await api<AccountDetail>('account', {
                      label: label.trim(),
                      fallback: fallback.trim(),
                    }),
                  ),
                )
              }}
            >
              <Field>
                <FieldLabel>Name</FieldLabel>
                <Input
                  value={label}
                  onValueChange={setLabel}
                  placeholder="Acme, Client, Personal…"
                  maxLength={60}
                  required
                />
              </Field>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <div className="cardActions">
                <Button
                  type="submit"
                  className="primary large"
                  disabled={!!busy}
                >
                  {busy ? 'Adding…' : 'Add account'}
                </Button>
                <Button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setManual(false)
                    setError('')
                  }}
                >
                  Use an API token instead
                </Button>
              </div>
            </form>
          </section>
        ) : (
          <>
            <section className="card">
              <h2>
                <KeyRound size={18} /> 1. Paste an API token
              </h2>
              <p className="hint">
                powerbox uses it to deploy a small relay Worker to the account
                and to set up its domains. It is checked, encrypted and never
                shown again.
              </p>
              <form
                className="inlineForm"
                onSubmit={(e) => {
                  e.preventDefault()
                  void submit('find', async () => {
                    const { accounts } = await api<{
                      accounts: CloudflareAccountChoice[]
                    }>('cloudflare/accounts', { token: token.trim() })
                    setChoices(accounts)
                    const open = accounts.filter((a) => !a.connected)
                    if (open.length === 1) pick(open[0])
                    else setPicked(null)
                  })
                }}
              >
                <Field>
                  <FieldLabel>API token</FieldLabel>
                  <Input
                    type="password"
                    value={token}
                    onValueChange={(v) => {
                      setToken(v)
                      setChoices(null)
                      setPicked(null)
                    }}
                    placeholder="Cloudflare API token"
                    autoComplete="off"
                    spellCheck={false}
                    required
                  />
                </Field>
                <Button
                  type="submit"
                  className={choices ? '' : 'primary'}
                  disabled={!!busy || token.trim().length < 20}
                >
                  {busy === 'find' ? 'Checking…' : 'Find accounts'}
                </Button>
              </form>
              {!choices && error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <details className="disclosure">
                <summary>Permissions the token needs</summary>
                <ul className="permissionList">
                  {permissions.map(([scope, name, level, why]) => (
                    <li key={name}>
                      <span>
                        <b>{name}</b> · {level}
                      </span>
                      <small>
                        {scope} · {why}
                      </small>
                    </li>
                  ))}
                </ul>
                <a
                  className="button ghost small"
                  href="https://dash.cloudflare.com/profile/api-tokens"
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Create a token <ExternalLink size={14} />
                </a>
              </details>
            </section>

            {choices && (
              <section className="card">
                <h2>
                  <Cloud size={18} /> 2. Choose the account
                </h2>
                {choices.length === 0 ? (
                  <p className="hint">This token can’t reach any account.</p>
                ) : (
                  <ul className="domainList" role="listbox">
                    {choices.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          role="option"
                          className="domainRow choiceRow"
                          aria-selected={picked?.id === c.id}
                          disabled={!!c.connected}
                          onClick={() => pick(c)}
                        >
                          <span className="domainIcon">
                            {picked?.id === c.id ? (
                              <Check size={18} />
                            ) : (
                              <Cloud size={18} />
                            )}
                          </span>
                          <span className="domainMain">
                            <b>{c.name}</b>
                            <small>
                              {c.id.slice(0, 8)}…
                              {c.host && ' · powerbox runs here'}
                            </small>
                          </span>
                          {c.connected && (
                            <span className="status" data-state="ready">
                              Connected
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {picked && (
              <section className="card">
                <h2>
                  {picked.host ? (
                    <ShieldCheck size={18} />
                  ) : (
                    <Rocket size={18} />
                  )}{' '}
                  3. {picked.host ? 'Add to the main account' : 'Connect'}
                </h2>
                <p className="hint">
                  {picked.host
                    ? 'powerbox runs on this account, so its domains deliver straight to powerbox. The token is added to the main account and no relay is needed.'
                    : `powerbox deploys the relay to ${picked.name}, connects it with a new secret and checks mail can flow both ways. This takes a few seconds.`}
                </p>
                <form
                  className="connectForm"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void submit('connect', async () =>
                      finish(
                        await api<AccountDetail>('account', {
                          label: label.trim() || picked.name.slice(0, 60),
                          token: token.trim(),
                          cloudflareAccount: picked.id,
                          ...(picked.host
                            ? {}
                            : {
                                worker: worker.trim(),
                                fallback: fallback.trim(),
                                subdomain: subdomain.trim(),
                                deploy: true,
                              }),
                        }),
                      ),
                    )
                  }}
                >
                  {!picked.host && (
                    <>
                      <Field>
                        <FieldLabel>Name</FieldLabel>
                        <Input
                          value={label}
                          onValueChange={setLabel}
                          maxLength={60}
                          required
                        />
                        <FieldDescription>Only you see this.</FieldDescription>
                      </Field>
                      <details className="disclosure">
                        <summary>Advanced</summary>
                        <Field>
                          <FieldLabel>Relay Worker name</FieldLabel>
                          <Input
                            value={worker}
                            onValueChange={setWorker}
                            pattern="[a-z0-9]([a-z0-9\-]{0,61}[a-z0-9])?"
                            spellCheck={false}
                            required
                          />
                        </Field>
                        <Field>
                          <FieldLabel>workers.dev subdomain</FieldLabel>
                          <Input
                            value={subdomain}
                            onValueChange={setSubdomain}
                            placeholder="Found automatically"
                            autoCapitalize="none"
                            spellCheck={false}
                          />
                          <FieldDescription>
                            Only if the token can’t read it: the part before
                            .workers.dev in this account’s Workers settings.
                          </FieldDescription>
                        </Field>
                        <Field>
                          <FieldLabel>Fallback address (optional)</FieldLabel>
                          <Input
                            type="email"
                            value={fallback}
                            onValueChange={setFallback}
                            placeholder="you@example.net"
                            spellCheck={false}
                          />
                          <FieldDescription>
                            If powerbox can’t take a message, the relay forwards
                            it here. It must be a verified destination address
                            in this account’s Email Routing.
                          </FieldDescription>
                        </Field>
                      </details>
                    </>
                  )}
                  {error && (
                    <p className="error" role="alert">
                      {error}
                    </p>
                  )}
                  <Button
                    type="submit"
                    className="primary large"
                    disabled={!!busy}
                  >
                    {busy === 'connect'
                      ? picked.host
                        ? 'Adding…'
                        : 'Deploying relay…'
                      : picked.host
                        ? 'Add token to main account'
                        : 'Deploy relay and connect'}
                  </Button>
                </form>
              </section>
            )}

            <p className="hint centered">
              Prefer not to share a token?{' '}
              <button
                type="button"
                className="linkButton"
                onClick={() => {
                  setManual(true)
                  setError('')
                }}
              >
                Deploy the relay yourself
              </button>
            </p>
          </>
        )}
      </div>
    </div>
  )
}
