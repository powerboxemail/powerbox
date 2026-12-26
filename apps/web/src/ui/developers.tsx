import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Check, KeyRound, Terminal, Webhook } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import type { Contact, DomainSummary, Identity } from '../model'
import { CopyBlock } from './accounts'
import { ago } from './data'
import { SuggestInput, type Suggestion } from './suggest-input'
import { toast } from './toast'

export type ApiKeyMode = 'read-only' | 'draft-only' | 'send-guarded'

export type ApiKeyItem = {
  id: string
  name: string
  prefix: string
  mode: ApiKeyMode
  addresses: string[] | null
  recipientAllowlist: string[] | null
  maxSendsPerDay: number | null
  lastUsedAt: number | null
  createdAt: number
}

export type WebhookItem = {
  id: string
  url: string
  events: string[]
  addressFilter: string | null
  domainFilter: string | null
  createdAt: number
}

export type DevelopersTransport = {
  listKeys: () => Promise<{ items: ApiKeyItem[] }>
  createKey: (body: {
    name: string
    mode: ApiKeyMode
    addresses?: string[]
    recipientAllowlist?: string[]
    maxSendsPerDay?: number
  }) => Promise<{ key: ApiKeyItem; secret: string }>
  revokeKey: (id: string) => Promise<{ ok: boolean }>
  listWebhooks: () => Promise<{ items: WebhookItem[] }>
  createWebhook: (body: {
    url: string
    events: string[]
    domainFilter?: string
    addressFilter?: string
  }) => Promise<{ webhook: WebhookItem; secret: string }>
  deleteWebhook: (id: string) => Promise<{ ok: boolean }>
  /** People this workspace writes with, to suggest as allowed recipients. */
  listContacts?: () => Promise<{ items: Contact[] }>
}

async function deleteJson(path: string): Promise<{ ok: boolean }> {
  const res = await fetch(`/api/${path}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  })
  const data = (await res.json().catch(() => ({}))) as { error?: string; ok?: boolean }
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`)
  return { ok: Boolean(data.ok ?? true) }
}

const defaultTransport: DevelopersTransport = {
  listKeys: () => api<{ items: ApiKeyItem[] }>('v1/keys'),
  createKey: (body) => api<{ key: ApiKeyItem; secret: string }>('v1/keys', body),
  revokeKey: (id) => deleteJson(`v1/keys/${encodeURIComponent(id)}`),
  listWebhooks: () => api<{ items: WebhookItem[] }>('v1/webhooks'),
  createWebhook: (body) =>
    api<{ webhook: WebhookItem; secret: string }>('v1/webhooks', body),
  deleteWebhook: (id) => deleteJson(`v1/webhooks/${encodeURIComponent(id)}`),
  listContacts: () => api<{ items: Contact[] }>('contacts'),
}

const KEY_NAMES = [
  'Support agent',
  'Claude',
  'Cursor',
  'Website backend',
  'Transactional email',
  'CI',
]
const SEND_LIMITS: Suggestion[] = [
  { value: '10', note: 'Trying it out' },
  { value: '50', note: 'One agent' },
  { value: '200', note: 'A busy inbox' },
  { value: '1000', note: 'An app’s own mail' },
]

/** Anyone can have an address at these, so allowing the domain allows anyone. */
const PUBLIC_MAIL =
  /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|pm|gmx|zoho|fastmail|hey|mail|yandex|qq|163)\.(com|net|org|me|ch|ru|de|fr|it|es|jp|in|(co|com)\.[a-z]{2})$/

/** Who a key may write to: domains first, each one covering everybody at it. */
export function recipientSuggestions(
  contacts: readonly Contact[],
  ownDomains: readonly string[],
): Suggestion[] {
  const people = new Map<string, number>()
  for (const { email } of contacts) {
    const domain = email.split('@')[1]!
    if (!PUBLIC_MAIL.test(domain) && !ownDomains.includes(domain))
      people.set(domain, (people.get(domain) ?? 0) + 1)
  }
  const domains = [...people].sort((a, b) => b[1] - a[1]).map(([d]) => d)
  return [
    ...ownDomains.map((d) => ({ value: '@' + d, note: 'Your domain' })),
    ...domains.slice(0, 4).map((d) => ({ value: '@' + d, note: 'Everyone there' })),
    ...contacts.map((c) => ({ value: c.email, note: c.name ?? undefined })),
    ...domains.slice(4).map((d) => ({ value: '@' + d, note: 'Everyone there' })),
  ]
}

export function DevelopersSettings({
  admin,
  identities = [],
  domains = [],
  origin,
  transport = defaultTransport,
}: {
  admin: boolean
  /** This workspace's addresses and domains, to suggest. */
  identities?: readonly Pick<Identity, 'address' | 'display_name'>[]
  domains?: readonly Pick<DomainSummary, 'name'>[]
  origin?: string
  transport?: DevelopersTransport
}) {
  const [keys, setKeys] = useState<ApiKeyItem[]>([])
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([])
  const [name, setName] = useState('')
  const [mode, setMode] = useState<ApiKeyMode>('draft-only')
  const [addresses, setAddresses] = useState('')
  const [allowlist, setAllowlist] = useState('')
  const [maxSends, setMaxSends] = useState('50')
  const [mintedSecret, setMintedSecret] = useState<string | null>(null)
  const [hookUrl, setHookUrl] = useState('')
  const [hookDomain, setHookDomain] = useState('')
  const [evReceived, setEvReceived] = useState(true)
  const [evSent, setEvSent] = useState(true)
  const [evBounced, setEvBounced] = useState(false)
  const [hookSecret, setHookSecret] = useState<string | null>(null)
  const [contacts, setContacts] = useState<Contact[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const baseUrl =
    origin ?? (typeof window !== 'undefined' ? window.location.origin : 'https://app.powerbox.email')

  const refresh = async () => {
    const [k, w] = await Promise.all([
      transport.listKeys().catch(() => ({ items: [] })),
      transport.listWebhooks().catch(() => ({ items: [] })),
    ])
    setKeys(k.items)
    setWebhooks(w.items)
  }

  useEffect(() => {
    if (admin) void refresh()
  }, [admin])

  // Only a key that sends asks who to.
  const guarded = mode === 'send-guarded'
  useEffect(() => {
    if (!admin || !guarded || contacts) return
    let live = true
    void transport
      .listContacts?.()
      .then((res) => live && setContacts(res.items))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [admin, guarded, contacts, transport])

  if (!admin) {
    return (
      <section className="card">
        <h2>
          <KeyRound size={18} /> API &amp; MCP
        </h2>
        <p className="hint">
          Only workspace admins can manage scoped API keys and webhooks.
        </p>
      </section>
    )
  }

  const onCreateKey = async () => {
    const cleanName = name.trim()
    if (!cleanName) return
    setBusy('create-key')
    try {
      const addrList = addresses
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const recipientList = allowlist
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const parsedCap = Number(maxSends)
      const res = await transport.createKey({
        name: cleanName,
        mode,
        addresses: addrList.length ? addrList : undefined,
        recipientAllowlist:
          mode === 'send-guarded' && recipientList.length ? recipientList : undefined,
        maxSendsPerDay:
          mode === 'send-guarded' && Number.isFinite(parsedCap) && parsedCap > 0
            ? Math.min(Math.floor(parsedCap), 100_000)
            : undefined,
      })
      setMintedSecret(res.secret)
      setName('')
      setAddresses('')
      setAllowlist('')
      await refresh()
      toast(`Created API key "${res.key.name}"`)
    } catch (err) {
      toast((err as Error).message, { type: 'error' })
    } finally {
      setBusy(null)
    }
  }

  const onRevokeKey = async (item: ApiKeyItem) => {
    setBusy(`revoke-${item.id}`)
    try {
      await transport.revokeKey(item.id)
      await refresh()
      toast(`Revoked "${item.name}"`)
    } catch (err) {
      toast((err as Error).message, { type: 'error' })
    } finally {
      setBusy(null)
    }
  }

  const onCreateWebhook = async () => {
    const cleanUrl = hookUrl.trim()
    const events = [
      ...(evReceived ? ['mail.received'] : []),
      ...(evSent ? ['mail.sent'] : []),
      ...(evBounced ? ['mail.bounced'] : []),
    ]
    if (!cleanUrl || !events.length) return
    setBusy('create-hook')
    try {
      const res = await transport.createWebhook({
        url: cleanUrl,
        events,
        domainFilter: hookDomain.trim() || undefined,
      })
      setHookSecret(res.secret)
      setHookUrl('')
      setHookDomain('')
      await refresh()
      toast('Webhook created')
    } catch (err) {
      toast((err as Error).message, { type: 'error' })
    } finally {
      setBusy(null)
    }
  }

  const onDeleteWebhook = async (item: WebhookItem) => {
    setBusy(`del-hook-${item.id}`)
    try {
      await transport.deleteWebhook(item.id)
      await refresh()
      toast('Webhook removed')
    } catch (err) {
      toast((err as Error).message, { type: 'error' })
    } finally {
      setBusy(null)
    }
  }

  const ownDomains = domains.map((d) => d.name)

  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        powerbox: {
          type: 'http',
          url: `${baseUrl}/api/v1/mcp`,
          headers: {
            Authorization: `Bearer ${mintedSecret ?? 'pb_live_your_scoped_key'}`,
          },
        },
      },
    },
    null,
    2,
  )

  return (
    <>
      <section className="card" id="api-keys">
        <h2>
          <KeyRound size={18} /> Scoped API keys
        </h2>
        <p className="hint">
          Issue address-scoped keys for backends and AI agents. Keys are SHA-256 hashed at rest.
        </p>

        <SuggestInput
          label="Key name"
          value={name}
          onValueChange={setName}
          suggestions={KEY_NAMES.filter(
            (n) => !keys.some((k) => k.name === n),
          ).map((value) => ({ value }))}
          placeholder="e.g. Support agent"
        />

        <Field>
          <FieldLabel>Permission mode</FieldLabel>
          <SegmentedControl
            value={mode}
            onValueChange={(v) => v && setMode(v as ApiKeyMode)}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="read-only">Read-only</SegmentedControlItem>
            <SegmentedControlItem value="draft-only">Draft-only</SegmentedControlItem>
            <SegmentedControlItem value="send-guarded">Send-guarded</SegmentedControlItem>
          </SegmentedControl>
        </Field>

        <SuggestInput
          list
          label="Address scope"
          value={addresses}
          onValueChange={setAddresses}
          suggestions={identities.map((i) => ({
            value: i.address,
            note: i.display_name ?? undefined,
          }))}
          placeholder="agent@acme.dev, support@acme.dev"
          description="Keep an agent’s key to these addresses, so it can never read other mail. Leave blank for all of them."
        />

        {guarded && (
          <>
            <SuggestInput
              list
              label="Recipient allowlist"
              value={allowlist}
              onValueChange={setAllowlist}
              suggestions={recipientSuggestions(contacts ?? [], ownDomains)}
              placeholder="@partner.io, ops@example.com"
              description="Leave blank to allow anyone."
            />
            <SuggestInput
              label="Daily send limit"
              value={maxSends}
              onValueChange={(next) => setMaxSends(next.replace(/\D/g, ''))}
              suggestions={SEND_LIMITS}
              inputMode="numeric"
              placeholder="50"
            />
          </>
        )}

        <div className="cardActions">
          <Button
            className="primary"
            disabled={busy === 'create-key' || !name.trim()}
            onClick={() => void onCreateKey()}
          >
            Create API key
          </Button>
        </div>

        {mintedSecret && (
          <div className="secretOnce" role="status">
            <p className="hint">Copy this key now — it will not be shown again:</p>
            <CopyBlock
              value={mintedSecret}
              mask={mintedSecret}
              label="New API key"
            />
          </div>
        )}

        {keys.length > 0 && (
          <ul className="addressRows">
            {keys.map((item) => (
              <li key={item.id} className="addressRow">
                <span className="addressMain">
                  <b>{item.name}</b>
                  <small className="hint">
                    {item.prefix}… · {item.mode}
                    {item.addresses?.length ? ` · ${item.addresses.join(', ')}` : ' · all addresses'}
                    {item.lastUsedAt ? ` · used ${ago(item.lastUsedAt)}` : ''}
                  </small>
                </span>
                <Button
                  className="ghost small"
                  aria-label={`Revoke ${item.name}`}
                  disabled={busy === `revoke-${item.id}`}
                  onClick={() => void onRevokeKey(item)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card" id="mcp">
        <h2>
          <Terminal size={18} /> MCP server for AI agents
        </h2>
        <p className="hint">
          Connect Claude Code, T3 Code or Cursor to this inbox. There’s nothing to
          install: create a key above, then add this to <code>.mcp.json</code> in
          your project, or <code>.cursor/mcp.json</code> for Cursor. The file
          holds your key, so keep it out of git.
        </p>
        <CopyBlock
          value={mcpConfig}
          mask={mintedSecret ?? undefined}
          label="MCP config"
        />
      </section>

      <section className="card" id="webhooks">
        <h2>
          <Webhook size={18} /> Signed webhooks
        </h2>
        <p className="hint">
          Receive HMAC-SHA256 signed POST notifications (<code>X-Powerbox-Signature</code>).
        </p>

        <Field>
          <FieldLabel>Webhook URL</FieldLabel>
          <Input
            type="url"
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            placeholder="https://api.example.com/powerbox"
          />
        </Field>

        <SuggestInput
          label="Domain filter"
          value={hookDomain}
          onValueChange={setHookDomain}
          suggestions={ownDomains.map((value) => ({ value }))}
          placeholder="acme.dev (optional)"
        />

        <div className="checkboxRow" role="group" aria-label="Events to send">
          <Field className="checkField">
            <Checkbox checked={evReceived} onCheckedChange={(v) => setEvReceived(v === true)}>
              <CheckboxIndicator>
                <Check size={12} />
              </CheckboxIndicator>
            </Checkbox>
            <FieldLabel>mail.received</FieldLabel>
          </Field>
          <Field className="checkField">
            <Checkbox checked={evSent} onCheckedChange={(v) => setEvSent(v === true)}>
              <CheckboxIndicator>
                <Check size={12} />
              </CheckboxIndicator>
            </Checkbox>
            <FieldLabel>mail.sent</FieldLabel>
          </Field>
          <Field className="checkField">
            <Checkbox checked={evBounced} onCheckedChange={(v) => setEvBounced(v === true)}>
              <CheckboxIndicator>
                <Check size={12} />
              </CheckboxIndicator>
            </Checkbox>
            <FieldLabel>mail.bounced</FieldLabel>
          </Field>
        </div>

        <div className="cardActions">
          <Button
            className="primary"
            disabled={
              busy === 'create-hook' ||
              !hookUrl.trim() ||
              !(evReceived || evSent || evBounced)
            }
            onClick={() => void onCreateWebhook()}
          >
            Add webhook
          </Button>
        </div>

        {hookSecret && (
          <div className="secretOnce" role="status">
            <p className="hint">
              Copy this signing secret now — it will not be shown again:
            </p>
            <CopyBlock
              value={hookSecret}
              mask={hookSecret}
              label="Webhook signing secret"
            />
          </div>
        )}

        {webhooks.length > 0 && (
          <ul className="addressRows">
            {webhooks.map((w) => (
              <li key={w.id} className="addressRow">
                <span className="addressMain">
                  <b>{w.url}</b>
                  <small className="hint">
                    {w.events.join(', ')}
                    {w.domainFilter ? ` · @${w.domainFilter}` : ''}
                  </small>
                </span>
                <Button
                  className="ghost small"
                  aria-label={`Delete webhook ${w.url}`}
                  disabled={busy === `del-hook-${w.id}`}
                  onClick={() => void onDeleteWebhook(w)}
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
