import {
  createFileRoute,
  Link,
  useRouter,
  redirect,
} from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@ui-sdk/react/alert-dialog'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  ArrowLeft,
  Globe,
  History,
  KeyRound,
  Plus,
  RefreshCcw,
  Rocket,
  RotateCw,
  Settings2,
  Trash2,
  Unplug,
  Wand2,
} from 'lucide-react'
import { DomainIcon } from '../ui/domain-icon'
import { useEffect, useState } from 'react'
import type { AccountDetail, Check, Readiness } from '../model'
import { api } from '../mail-api'
import { accountNote, CopyBlock } from '../ui/accounts'
import { ago, loadSession } from '../ui/data'
import { CheckRow, CopyValue, StatusPill, Step } from '../ui/domains'
import { toast } from '../ui/toast'

export const Route = createFileRoute('/_app/settings/accounts/$account')({
  // Only admins change the workspace's setup; the server refuses others too.
  beforeLoad: ({ context }) => {
    if (!context.session.admin)
      throw redirect({
        to: '/settings/$section',
        params: { section: 'domains' },
      })
  },
  loader: ({ params }) =>
    api<AccountDetail>(
      'account?' + new URLSearchParams({ id: params.account }),
    ),
  staleTime: 0,
  component: AccountPage,
})

const checkLabels: Record<string, string> = {
  relay: 'Relay',
  origin: 'powerbox address',
  inbound: 'Relay to powerbox',
  sending: 'Email Sending',
  token: 'API token',
}

function CheckList({ checks }: { checks: [string, Check | undefined][] }) {
  return (
    <ul className="checks">
      {checks.map(
        ([key, check]) =>
          check && (
            <CheckRow key={key} label={checkLabels[key] ?? key} check={check} />
          ),
      )}
    </ul>
  )
}

function Confirm({
  trigger,
  title,
  description,
  action,
  onConfirm,
  disabled,
}: {
  trigger: React.ReactNode
  title: string
  description: string
  action: string
  onConfirm: () => void
  disabled?: boolean
}) {
  return (
    <AlertDialog
      onOpenChange={(open, details) => {
        if (!open && details.returnValue === 'confirm') onConfirm()
      }}
    >
      <AlertDialogTrigger className="button ghost danger" disabled={disabled}>
        {trigger}
      </AlertDialogTrigger>
      <AlertDialogBackdrop className="backdrop" />
      <AlertDialogContent className="dialog">
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        <div className="dialogActions">
          <AlertDialogClose className="ghost">Cancel</AlertDialogClose>
          <AlertDialogClose
            value="confirm"
            className="primary dangerFill"
            data-agent-confirm={title}
          >
            {action}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function AccountPage() {
  const loaded = Route.useLoaderData()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const [a, setA] = useState(loaded)
  const [busy, setBusy] = useState('')
  const [label, setLabel] = useState(loaded.label)
  const [relayUrl, setRelayUrl] = useState(loaded.relayUrl ?? '')
  const [token, setToken] = useState('')
  const [cfAccount, setCfAccount] = useState(loaded.cloudflareAccount ?? '')
  const [fallback, setFallback] = useState(loaded.fallback ?? '')
  const [subdomain, setSubdomain] = useState('')
  useEffect(() => {
    setA(loaded)
    setLabel(loaded.label)
    setRelayUrl(loaded.relayUrl ?? '')
    setCfAccount(loaded.cloudflareAccount ?? '')
    setFallback(loaded.fallback ?? '')
  }, [loaded])

  const run = async (key: string, work: () => Promise<void>, done?: string) => {
    setBusy(key)
    try {
      await work()
      if (done) toast(done, { type: 'success' })
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy('')
    }
  }
  const apply = async (next: AccountDetail) => {
    setA(next)
    await loadSession(true)
    await router.invalidate()
    // The change went through, but something needs the owner's attention.
    if (next.notice) throw new Error(next.notice)
  }
  const update = (key: string, patch: object, done: string) =>
    run(
      key,
      async () =>
        apply(
          await api<AccountDetail>('account/update', { id: a.id, ...patch }),
        ),
      done,
    )
  const action = (name: 'check' | 'deploy' | 'rotate-secret', done?: string) =>
    run(
      name,
      async () =>
        apply(
          await api<AccountDetail>('account/action', {
            id: a.id,
            action: name,
          }),
        ),
      done,
    )

  const checks = Object.entries(a.checks)
  const connected: Readiness = !a.relayUrl
    ? 'action'
    : !a.checkedAt
      ? 'unknown'
      : a.state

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
          <div className="domainTitle">
            <h1>{a.label}</h1>
            <small>
              {accountNote(a)} · checked {ago(a.checkedAt)}
            </small>
          </div>
          <Button
            className="ghost icon"
            aria-label="Check again"
            title="Check again"
            disabled={!!busy || (!a.home && !a.relayUrl && !a.automated)}
            onClick={() => action('check')}
            data-spinning={busy === 'check' || undefined}
          >
            <RotateCw size={18} />
          </Button>
        </div>
      </header>
      <div className="settingsBody">
        <div className="summaryPills">
          <StatusPill state={a.state} label={a.home ? 'Account' : 'Relay'} />
          {a.lastInboundAt && (
            <span className="status" data-state="ready">
              Last mail {ago(a.lastInboundAt)}
            </span>
          )}
        </div>

        {a.notice && (
          <p className="notice warn" role="status">
            {a.notice}
          </p>
        )}
        {a.rotating && !a.notice && (
          <p className="notice warn" role="status">
            {a.managed
              ? 'A secret rotation hasn’t been confirmed by the relay yet. Deploy it again to finish.'
              : 'Secret rotation in progress. Save the new settings file and deploy the relay. The old secret keeps working until the relay answers with the new one.'}
          </p>
        )}

        {a.home ? (
          <section className="card">
            <h2>
              <Settings2 size={18} /> Main account
            </h2>
            <p className="hint">
              powerbox runs on this Cloudflare account, so its domains deliver
              straight to the <code>{a.worker}</code> Worker with no relay.
              {!a.automated &&
                ' Add an API token for automatic setup of its domains.'}
            </p>
            {checks.length > 0 && <CheckList checks={checks} />}
          </section>
        ) : a.managed ? (
          <section className="card">
            <div className="cardHead">
              <div>
                <h2>
                  <Rocket size={18} /> Relay
                </h2>
                <p className="hint">
                  powerbox deployed <code>{a.worker}</code>{' '}
                  {a.relayVersion && <>version {a.relayVersion} </>}
                  to this account and manages it for you.
                </p>
              </div>
              <Button
                className={
                  a.updateAvailable || a.state === 'action' ? 'primary' : ''
                }
                disabled={!!busy}
                onClick={() =>
                  action(
                    'deploy',
                    a.updateAvailable
                      ? 'Relay updated'
                      : 'Relay deployed again',
                  )
                }
              >
                <Rocket size={16} />
                {busy === 'deploy'
                  ? 'Deploying…'
                  : a.updateAvailable
                    ? `Update to ${a.latestVersion}`
                    : 'Deploy again'}
              </Button>
            </div>
            {a.relayUrl && <CopyValue value={a.relayUrl} />}
            {checks.length > 0 && <CheckList checks={checks} />}
          </section>
        ) : (
          <>
            {a.automated && (
              <section className="card">
                <h2>
                  <Rocket size={18} /> Let powerbox deploy the relay
                </h2>
                <p className="hint">
                  This account has an API token, so powerbox can deploy and
                  update the relay itself instead of the steps below.
                </p>
                <form
                  className="inlineForm"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void run(
                      'deploy',
                      async () =>
                        apply(
                          await api<AccountDetail>('account/action', {
                            id: a.id,
                            action: 'deploy',
                            subdomain: subdomain.trim(),
                          }),
                        ),
                      'Relay deployed',
                    )
                  }}
                >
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
                      Only needed if powerbox asks: the part before .workers.dev
                      in this account’s Workers settings.
                    </FieldDescription>
                  </Field>
                  <Button type="submit" className="primary" disabled={!!busy}>
                    {busy === 'deploy' ? 'Deploying…' : 'Deploy relay'}
                  </Button>
                </form>
              </section>
            )}
            {a.setup && (
              <Step
                icon={<KeyRound size={18} />}
                title="1. Save the relay settings"
                state={a.relayUrl && !a.rotating ? 'ready' : 'action'}
              >
                <p className="hint">
                  In your powerbox checkout, save this as{' '}
                  <code>apps/relay/.env.{a.setup.name}</code> and add a Wrangler
                  API token for the {a.label} account. Keep the file private:
                  the secret lets the relay deliver mail to you.
                </p>
                <CopyBlock
                  label="Relay settings file"
                  value={a.setup.file}
                  mask={/(?<=RELAY_SECRET=).+/g}
                />
              </Step>
            )}
            {a.setup && (
              <Step
                icon={<Rocket size={18} />}
                title="2. Deploy the relay"
                state={a.relayUrl && !a.rotating ? 'ready' : 'action'}
              >
                <p className="hint">
                  Run this from the repository root. It deploys the{' '}
                  <code>{a.worker}</code> Worker to {a.label} and uploads its
                  secrets, then prints the Worker’s URL.
                </p>
                <CopyValue value={a.setup.command} />
              </Step>
            )}
            <Step
              icon={<Unplug size={18} />}
              title="3. Connect"
              state={connected}
            >
              <form
                className="inlineForm"
                onSubmit={(e) => {
                  e.preventDefault()
                  void update(
                    'url',
                    { relayUrl: relayUrl.trim() || null },
                    relayUrl.trim()
                      ? 'Relay URL saved and checked'
                      : 'Relay URL removed',
                  )
                }}
              >
                <Field>
                  <FieldLabel>Relay URL</FieldLabel>
                  <Input
                    value={relayUrl}
                    onValueChange={setRelayUrl}
                    placeholder={`https://${a.worker}.your-subdomain.workers.dev`}
                    inputMode="url"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                </Field>
                <Button type="submit" className="primary" disabled={!!busy}>
                  {busy === 'url' ? 'Checking…' : 'Save and check'}
                </Button>
              </form>
              {checks.length > 0 && <CheckList checks={checks} />}
            </Step>
          </>
        )}

        <section className="card">
          <div className="cardHead">
            <div>
              <h2>
                <Globe size={18} /> Domains
              </h2>
              <p className="hint">
                {a.domainNames.length
                  ? 'Domains whose mail goes through this account.'
                  : 'Connect a domain that lives on this Cloudflare account.'}
              </p>
            </div>
            <Link
              to="/settings/domains/new"
              search={{ account: a.id }}
              className="button primary"
            >
              <Plus size={16} />
              <span>Connect</span>
            </Link>
          </div>
          {a.domainNames.length > 0 && (
            <ul className="domainList">
              {a.domainNames.map((name) => (
                <li key={name}>
                  <Link
                    to="/settings/domains/$domain"
                    params={{ domain: name }}
                    className="domainRow"
                  >
                    <span className="domainIcon">
                      <DomainIcon domain={name} />
                    </span>
                    <span className="domainMain">
                      <b>{name}</b>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <h2>
            <Wand2 size={18} /> Details
          </h2>
          <form
            className="inlineForm"
            onSubmit={(e) => {
              e.preventDefault()
              void update('label', { label: label.trim() }, 'Name saved')
            }}
          >
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input
                value={label}
                onValueChange={setLabel}
                maxLength={60}
                required
              />
            </Field>
            <Button type="submit" disabled={!!busy || label.trim() === a.label}>
              Save
            </Button>
          </form>
          {a.tokenFromEnv ? (
            <p className="hint">
              The <code>CF_API_TOKEN</code> Worker secret sets this account’s
              API token.
            </p>
          ) : (
            <form
              className="connectForm"
              onSubmit={(e) => {
                e.preventDefault()
                void update(
                  'token',
                  {
                    ...(a.managed
                      ? {}
                      : { cloudflareAccount: cfAccount.trim() || null }),
                    ...(token.trim() ? { token: token.trim() } : {}),
                  },
                  'API token saved',
                ).then(() => setToken(''))
              }}
            >
              <Field>
                <FieldLabel>API token</FieldLabel>
                <Input
                  type="password"
                  value={token}
                  onValueChange={setToken}
                  placeholder={
                    a.automated
                      ? 'Saved. Enter a new token to replace it'
                      : 'Optional'
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
                <FieldDescription>
                  {a.managed
                    ? 'powerbox uses it to update and remove the relay and to set up domains. '
                    : `Lets powerbox configure Email Routing, Email Sending and DNS on ${a.label}. `}
                  Stored encrypted
                  {a.tokenExpiresAt
                    ? ` · expires ${new Date(a.tokenExpiresAt).toLocaleDateString()}`
                    : ''}
                  .
                </FieldDescription>
              </Field>
              {!a.managed && (
                <Field>
                  <FieldLabel>Account ID</FieldLabel>
                  <Input
                    value={cfAccount}
                    onValueChange={setCfAccount}
                    placeholder="Found from the token when left empty"
                    autoComplete="off"
                    spellCheck={false}
                    pattern="[a-fA-F0-9]{32}"
                  />
                </Field>
              )}
              <div className="cardActions">
                <Button type="submit" disabled={!!busy}>
                  {busy === 'token' ? 'Saving…' : 'Save'}
                </Button>
                {a.automated && !a.managed && (
                  <Button
                    type="button"
                    className="ghost"
                    disabled={!!busy}
                    onClick={() =>
                      update('token', { token: null }, 'API token removed')
                    }
                  >
                    Remove token
                  </Button>
                )}
              </div>
            </form>
          )}
          {!a.home && (
            <form
              className="inlineForm"
              onSubmit={(e) => {
                e.preventDefault()
                void update(
                  'fallback',
                  { fallback: fallback.trim() || null },
                  a.managed
                    ? 'Fallback saved and relay updated'
                    : 'Fallback saved. Deploy the relay again to use it.',
                )
              }}
            >
              <Field>
                <FieldLabel>Fallback address</FieldLabel>
                <Input
                  type="email"
                  value={fallback}
                  onValueChange={setFallback}
                  placeholder="Optional verified Email Routing destination"
                  spellCheck={false}
                />
              </Field>
              <Button
                type="submit"
                disabled={!!busy || fallback.trim() === (a.fallback ?? '')}
              >
                {busy === 'fallback' ? 'Saving…' : 'Save'}
              </Button>
            </form>
          )}
        </section>

        {!a.home && (
          <section className="card danger">
            <div className="cardHead">
              <div>
                <h2>Rotate relay secret</h2>
                <p className="hint">
                  {a.managed
                    ? 'Creates a new secret and deploys the relay with it. Mail keeps flowing during the switch.'
                    : 'Creates a new secret. The old one keeps working until you deploy the relay with the new one, so no mail is lost.'}
                </p>
              </div>
              <Confirm
                trigger={
                  <>
                    <RefreshCcw size={16} /> Rotate
                  </>
                }
                title={`Rotate the ${a.label} relay secret?`}
                description={
                  a.managed
                    ? 'powerbox deploys the relay with a new secret. The old secret stops working a few minutes after the relay confirms the new one.'
                    : 'Update the settings file and run the deploy command again. The old secret stops working a few minutes after the relay answers with the new one.'
                }
                action="Rotate secret"
                disabled={!!busy}
                onConfirm={() =>
                  action(
                    'rotate-secret',
                    a.managed ? 'Secret rotated' : undefined,
                  )
                }
              />
            </div>
            <div className="cardHead">
              <div>
                <h2>Remove {a.label}</h2>
                <p className="hint">
                  {a.domainNames.length
                    ? 'Disconnect its domains first.'
                    : a.managed
                      ? 'Deletes the relay Worker from Cloudflare, then removes the account and its credentials from powerbox.'
                      : 'Removes the account and its credentials from powerbox. Delete the relay Worker in Cloudflare yourself.'}
                </p>
              </div>
              <Confirm
                trigger={
                  <>
                    <Trash2 size={16} /> Remove
                  </>
                }
                title={`Remove ${a.label}?`}
                description="powerbox forgets this account, its relay secret and its API token."
                action="Remove account"
                disabled={!!busy || a.domainNames.length > 0}
                onConfirm={() =>
                  run(
                    'remove',
                    async () => {
                      const result = await api<{ warning: string | null }>(
                        'account/action',
                        { id: a.id, action: 'remove' },
                      )
                      if (result.warning)
                        toast(result.warning, { type: 'error' })
                      await loadSession(true)
                      await router.invalidate()
                      await navigate({
                        to: '/settings/$section',
                        params: { section: 'domains' },
                      })
                    },
                    a.label + ' removed',
                  )
                }
              />
            </div>
          </section>
        )}

        {a.activity.length > 0 && (
          <section className="card">
            <h2>
              <History size={18} /> Activity
            </h2>
            <ul className="activityList">
              {a.activity.map((e, i) => (
                <li key={i}>
                  <span>
                    <b>{e.action}</b>
                    {e.detail && <small>{e.detail}</small>}
                  </span>
                  <time dateTime={new Date(e.at).toISOString()}>
                    {ago(e.at)}
                  </time>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  )
}
