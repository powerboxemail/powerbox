import {
  createFileRoute,
  Link,
  useRouteContext,
  useRouter,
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
import { Input } from '@ui-sdk/react/input'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import {
  ArrowLeft,
  AtSign,
  ExternalLink,
  Inbox,
  RotateCw,
  Send,
  ShieldCheck,
  Unplug,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { DomainDetail, Identity, Readiness } from '../model'
import { api } from '../mail-api'
import { ago, hue, initials, loadSession } from '../ui/data'
import { useAdmin } from '../ui/admin'
import {
  AddressAccessPopover,
  type AddressMemberRow,
} from '../ui/address-access'
import { CheckRow, RecordsTable, StatusPill, Step } from '../ui/domains'
import { PictureButton } from '../ui/picture-dialog'
import { OwnPicture } from '../ui/sender-avatar'
import { loadTeammates, type Teammate } from '../ui/team'
import { toast } from '../ui/toast'

export const Route = createFileRoute('/_app/settings/domains/$domain')({
  loader: ({ params }) =>
    api<DomainDetail>('domain?' + new URLSearchParams({ name: params.domain })),
  staleTime: 0,
  component: DomainPage,
})

type Action =
  | 'enable-receiving'
  | 'enable-sending'
  | 'catch-all-on'
  | 'catch-all-off'
  | 'add-dmarc'
  | 'tls-reporting'

function AddressRow({
  identity,
  readOnly,
  team,
  members,
  teammates,
  busy,
  onChange,
  onAddMember,
  onRemoveMember,
}: {
  identity: Identity
  readOnly: boolean
  team: boolean
  members: readonly AddressMemberRow[]
  teammates: readonly Teammate[]
  busy?: boolean
  onChange: (patch: {
    name?: string | null
    active?: boolean
    kind?: 'personal' | 'shared'
  }) => Promise<void>
  onAddMember: (input: {
    userEmail: string
    access: 'full' | 'read_only'
  }) => Promise<void>
  onRemoveMember: (userEmail: string) => Promise<void>
}) {
  const [name, setName] = useState(identity.display_name ?? '')
  useEffect(() => setName(identity.display_name ?? ''), [identity.display_name])
  return (
    <li className="addressRow" data-inactive={!identity.active || undefined}>
      {readOnly ? (
        <span
          className="avatar"
          style={{ '--h': hue(identity.address) } as React.CSSProperties}
        >
          {initials(identity.address)}
          <OwnPicture emails={[identity.address]} />
        </span>
      ) : (
        <PictureButton email={identity.address} name={identity.address} />
      )}
      <div className="addressMain">
        <b>
          {identity.address}
          {identity.source === 'catch-all' && (
            <em className="tag">catch-all</em>
          )}
        </b>
        <Input
          aria-label={'Sender name for ' + identity.address}
          placeholder="Sender name (optional)"
          value={name}
          maxLength={120}
          readOnly={readOnly}
          onValueChange={setName}
          onBlur={() => {
            if (name !== (identity.display_name ?? ''))
              void onChange({ name: name || null })
          }}
        />
      </div>
      {team && (
        <AddressAccessPopover
          address={identity.address}
          kind={identity.kind ?? 'shared'}
          members={members}
          teammates={teammates}
          readOnly={readOnly}
          busy={busy}
          onKindChange={(kind) => onChange({ kind })}
          onAdd={onAddMember}
          onRemove={onRemoveMember}
        />
      )}
      <label className="switchLabel">
        <Switch
          checked={!!identity.active}
          disabled={readOnly}
          onCheckedChange={(active) => void onChange({ active })}
        >
          <SwitchThumb />
        </Switch>
        <span className="visuallyHidden">
          Receive and send as {identity.address}
        </span>
      </label>
    </li>
  )
}

function DomainPage() {
  const loaded = Route.useLoaderData()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const [detail, setDetail] = useState(loaded)
  const [busy, setBusy] = useState('')
  const [local, setLocal] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [newKind, setNewKind] = useState<'personal' | 'shared'>('shared')
  const [allMembers, setAllMembers] = useState<AddressMemberRow[]>([])
  const [teammates, setTeammates] = useState<Teammate[]>([])
  useEffect(() => setDetail(loaded), [loaded])
  const d = detail
  const admin = useAdmin()
  const session = useRouteContext({ from: '/_app' }).session
  const { mainAccount } = session

  const loadMembers = async () => {
    if (!session.team) return
    const [m, t] = await Promise.all([
      api<{ members: AddressMemberRow[] }>('address/members')
        .then((r) => r.members)
        .catch(() => []),
      loadTeammates(session.email).catch(() => []),
    ])
    setAllMembers(m)
    setTeammates(t)
  }

  useEffect(() => {
    void loadMembers()
  }, [session.team, session.email])
  // Connected on a main account this workspace doesn't have.
  const stranded = d.homeAccount && !mainAccount && !d.simulated
  const manual = !d.automated && !d.simulated

  const refreshSession = async () => {
    await loadSession(true)
    await router.invalidate()
  }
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
  const act = (action: Action, done: string) =>
    run(
      action,
      async () => {
        setDetail(
          await api<DomainDetail>('domain/action', { name: d.name, action }),
        )
        await refreshSession()
      },
      done,
    )
  const recheck = () =>
    run('check', async () => {
      setDetail(
        await api<DomainDetail>(
          'domain?' + new URLSearchParams({ name: d.name, check: '1' }),
        ),
      )
      await refreshSession()
    })
  const reload = async () => {
    setDetail(
      await api<DomainDetail>(
        'domain?' + new URLSearchParams({ name: d.name }),
      ),
    )
    await refreshSession()
  }
  const records = (purpose: string) =>
    d.records.filter((r) => r.purpose === purpose)
  const deliver: Readiness = d.catchAll
    ? 'ready'
    : d.addresses.some((a) => a.active)
      ? manual
        ? 'unknown'
        : 'ready'
      : 'action'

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
            <h1>{d.name}</h1>
            <small>
              {d.simulated
                ? 'Local simulation'
                : d.zone
                  ? d.apex
                    ? 'Cloudflare zone'
                    : 'Subdomain of ' + d.zone
                  : 'Manual setup'}
              {d.homeAccount ? '' : ' · ' + d.accountLabel} · checked{' '}
              {ago(d.checkedAt)}
            </small>
          </div>
          <Button
            className="ghost icon"
            aria-label="Check again"
            title="Check again"
            disabled={!!busy}
            onClick={recheck}
            data-spinning={busy === 'check' || undefined}
          >
            <RotateCw size={18} />
          </Button>
        </div>
      </header>
      <div className="settingsBody">
        <div className="summaryPills">
          <StatusPill state={d.receiving} label="Receive" />
          <StatusPill state={d.sending} label="Send" />
          <StatusPill state={d.security} label="Protect" />
        </div>
        {stranded ? (
          <p className="notice warn banner">
            Mail for {d.name} can’t reach powerbox until it’s connected through
            your own Cloudflare account.{' '}
            <Link to="/settings/accounts/new">Add that account</Link>, then
            disconnect {d.name} below and connect it again from there.
          </p>
        ) : (
          manual && (
            <p className="notice warn banner">
              Manual setup. Add the records below in Cloudflare DNS, then check
              again.{' '}
              {d.homeAccount ? (
                <>
                  Set the <code>CF_API_TOKEN</code> Worker secret to let
                  powerbox do this for you.
                </>
              ) : (
                <>
                  Add an API token on the{' '}
                  <Link
                    to="/settings/accounts/$account"
                    params={{ account: d.account }}
                  >
                    {d.accountLabel} account page
                  </Link>{' '}
                  to let powerbox do this for you.
                </>
              )}
            </p>
          )
        )}

        <Step
          icon={<Inbox size={18} />}
          title="Receive mail"
          state={d.receiving}
        >
          <p className="hint">
            Cloudflare Email Routing accepts mail for {d.name} and hands it to
            powerbox.
          </p>
          <ul className="checks">
            <CheckRow label="MX records" check={d.checks.mx} />
            <CheckRow label="SPF record" check={d.checks.spf} />
            <CheckRow label="Email Routing" check={d.checks.routing} />
            <CheckRow label="Relay" check={d.checks.relay} />
          </ul>
          {d.checks.relay && !d.checks.relay.ok && !stranded && (
            <p className="notice">
              Mail for {d.name} reaches powerbox through the relay on{' '}
              {d.accountLabel}.{' '}
              <Link
                to="/settings/accounts/$account"
                params={{ account: d.account }}
              >
                Open the account
              </Link>
            </p>
          )}
          {d.receiving !== 'ready' &&
            admin &&
            d.automated &&
            (d.apex ? (
              <Button
                className="primary"
                disabled={!!busy}
                onClick={() =>
                  act('enable-receiving', 'Email Routing turned on')
                }
              >
                {busy === 'enable-receiving'
                  ? 'Turning on…'
                  : 'Turn on Email Routing'}
              </Button>
            ) : (
              <p className="notice">
                Cloudflare enables routing for subdomains in its dashboard:{' '}
                {d.zone} → Email → Email Routing → Settings → Subdomains. Then
                check again.{' '}
                <a
                  href="https://dash.cloudflare.com/?to=/:account/:zone/email/routing/settings"
                  target="_blank"
                  rel="noreferrer"
                >
                  Open Cloudflare <ExternalLink size={13} />
                </a>
              </p>
            ))}
          {manual && <RecordsTable records={records('receiving')} />}
        </Step>

        <Step icon={<AtSign size={18} />} title="Addresses" state={deliver}>
          {(d.apex || d.simulated) && (
            <label className="toggleRow">
              <span>
                <b>Catch-all</b>
                <small>
                  Receive mail sent to any address at {d.name}, even ones you
                  haven’t created.
                </small>
              </span>
              <Switch
                checked={d.catchAll}
                disabled={!!busy || manual || !admin}
                onCheckedChange={(on) =>
                  act(
                    on ? 'catch-all-on' : 'catch-all-off',
                    on ? 'Catch-all on' : 'Catch-all off',
                  )
                }
              >
                <SwitchThumb />
              </Switch>
            </label>
          )}
          {d.addresses.length > 0 && (
            <ul className="addressRows">
              {d.addresses.map((identity) => (
                <AddressRow
                  key={identity.address}
                  identity={identity}
                  readOnly={!admin}
                  team={session.team}
                  busy={!!busy}
                  members={allMembers.filter(
                    (m) =>
                      m.address.toLowerCase() ===
                      identity.address.toLowerCase(),
                  )}
                  teammates={teammates}
                  onChange={(patch) =>
                    run(
                      'address',
                      async () => {
                        await api('address/update', {
                          address: identity.address,
                          ...patch,
                        })
                        await reload()
                      },
                      patch.kind !== undefined
                        ? `Mailbox set to ${patch.kind}`
                        : patch.active === undefined
                          ? 'Sender name saved'
                          : patch.active
                            ? 'Address turned on'
                            : 'Address turned off',
                    )
                  }
                  onAddMember={(input) =>
                    run(
                      'member',
                      async () => {
                        await api('address/members', {
                          address: identity.address,
                          ...input,
                        })
                        await loadMembers()
                        await refreshSession()
                      },
                      `${input.userEmail} assigned to ${identity.address}`,
                    )
                  }
                  onRemoveMember={(userEmail) =>
                    run(
                      'member',
                      async () => {
                        await api('address/members/remove', {
                          address: identity.address,
                          userEmail,
                        })
                        await loadMembers()
                        await refreshSession()
                      },
                      `${userEmail} removed from ${identity.address}`,
                    )
                  }
                />
              ))}
            </ul>
          )}
          {admin && (
            <form
              className="newAddress"
              data-team={session.team || undefined}
              onSubmit={(e) => {
                e.preventDefault()
                const address = local.trim().toLowerCase() + '@' + d.name
                void run(
                  'create',
                  async () => {
                    await api('address', {
                      address,
                      name: displayName.trim() || undefined,
                      kind: session.team ? newKind : undefined,
                    })
                    setLocal('')
                    setDisplayName('')
                    await reload()
                    await loadMembers()
                  },
                  address + ' created',
                )
              }}
            >
              <label className="addressInput">
                <span className="visuallyHidden">New address</span>
                <Input
                  value={local}
                  onValueChange={setLocal}
                  required
                  pattern="[a-zA-Z0-9._+\-]+"
                  placeholder="hello"
                  autoCapitalize="none"
                  spellCheck={false}
                />
                <span className="suffix">@{d.name}</span>
              </label>
              <Input
                aria-label="Sender name"
                placeholder="Sender name (optional)"
                value={displayName}
                onValueChange={setDisplayName}
              />
              {session.team ? (
                <div className="newAddressFooter">
                  <SegmentedControl
                    aria-label="New mailbox type"
                    value={newKind}
                    onValueChange={(value) => {
                      if (value === 'personal' || value === 'shared')
                        setNewKind(value)
                    }}
                  >
                    <SegmentedControlIndicator />
                    <SegmentedControlItem value="personal">
                      Personal
                    </SegmentedControlItem>
                    <SegmentedControlItem value="shared">
                      Shared
                    </SegmentedControlItem>
                  </SegmentedControl>
                  <Button type="submit" className="primary" disabled={!!busy}>
                    {busy === 'create' ? 'Adding…' : 'Add address'}
                  </Button>
                </div>
              ) : (
                <Button type="submit" className="primary" disabled={!!busy}>
                  {busy === 'create' ? 'Adding…' : 'Add address'}
                </Button>
              )}
            </form>
          )}
          {manual && !d.catchAll && (
            <p className="notice">
              In Cloudflare → Email Routing → Routing rules, send each address
              to the Worker <code>{d.worker}</code>.
            </p>
          )}
        </Step>

        <Step icon={<Send size={18} />} title="Send mail" state={d.sending}>
          <p className="hint">
            Cloudflare Email Sending signs and delivers your replies from{' '}
            {d.name}.
          </p>
          <ul className="checks">
            <CheckRow label="Email Sending" check={d.checks.sending} />
            <CheckRow label="Bounce records" check={d.checks.bounce} />
            <CheckRow label="DKIM signature" check={d.checks.dkim} />
          </ul>
          {d.sending !== 'ready' && admin && d.automated && (
            <Button
              className="primary"
              disabled={!!busy}
              onClick={() => act('enable-sending', 'Email Sending turned on')}
            >
              {busy === 'enable-sending' ? 'Turning on…' : 'Turn on sending'}
            </Button>
          )}
          {manual && <RecordsTable records={records('sending')} />}
        </Step>

        <Step
          icon={<ShieldCheck size={18} />}
          title="Protect your domain"
          state={d.security}
        >
          <p className="hint">
            DMARC tells other servers how to treat mail that fails checks. TLS
            reports alert you to delivery problems.
          </p>
          <ul className="checks">
            <CheckRow label="DMARC policy" check={d.checks.dmarc} />
            <CheckRow label="TLS reporting" check={d.checks.tlsrpt} />
          </ul>
          {admin && d.automated && (
            <div className="cardActions">
              {!d.checks.dmarc?.ok && (
                <Button
                  disabled={!!busy}
                  onClick={() => act('add-dmarc', 'DMARC record added')}
                >
                  Add DMARC record
                </Button>
              )}
              {!d.checks.tlsrpt?.ok && (
                <Button
                  disabled={!!busy || !d.addresses.some((a) => a.active)}
                  onClick={() =>
                    act('tls-reporting', 'TLS reporting published')
                  }
                >
                  Publish TLS reporting
                </Button>
              )}
            </div>
          )}
          {manual && <RecordsTable records={records('security')} />}
        </Step>

        {admin && (
          <section className="card danger">
            <div className="cardHead">
              <div>
                <h2>Disconnect {d.name}</h2>
                <p className="hint">
                  Stops receiving and sending for its addresses. Existing mail
                  stays. Cloudflare settings and DNS are left unchanged.
                </p>
              </div>
              <AlertDialog
                onOpenChange={(open, details) => {
                  if (!open && details.returnValue === 'confirm')
                    void run(
                      'disconnect',
                      async () => {
                        await api('domain/action', {
                          name: d.name,
                          action: 'disconnect',
                        })
                        await refreshSession()
                        await navigate({
                          to: '/settings/$section',
                          params: { section: 'domains' },
                        })
                      },
                      d.name + ' disconnected',
                    )
                }}
              >
                <AlertDialogTrigger className="button ghost danger">
                  <Unplug size={16} />
                  Disconnect
                </AlertDialogTrigger>
                <AlertDialogBackdrop className="backdrop" />
                <AlertDialogContent className="dialog">
                  <AlertDialogTitle>Disconnect {d.name}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Its {d.addresses.length} addresses stop receiving and
                    sending mail in powerbox. You can connect the domain again
                    later.
                  </AlertDialogDescription>
                  <div className="dialogActions">
                    <AlertDialogClose className="ghost">
                      Cancel
                    </AlertDialogClose>
                    <AlertDialogClose
                      value="confirm"
                      className="primary dangerFill"
                      data-agent-confirm="Disconnects the domain from powerbox"
                    >
                      Disconnect
                    </AlertDialogClose>
                  </div>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
