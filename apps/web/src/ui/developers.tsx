import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Check, Copy, KeyRound, ShieldCheck, Terminal, Webhook } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import { ago } from './data'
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

export type AuditEntry = {
  id: string
  key_id: string | null
  actor: string
  action: string
  target: string | null
  status: string
  detail: string | null
  created_at: number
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
  listAudit: () => Promise<{ items: AuditEntry[] }>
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
  listAudit: () => api<{ items: AuditEntry[] }>('v1/audit?limit=25'),
}

export function DevelopersSettings({
  admin,
  origin,
  transport = defaultTransport,
}: {
  admin: boolean
  origin?: string
  transport?: DevelopersTransport
}) {
  const [keys, setKeys] = useState<ApiKeyItem[]>([])
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([])
  const [audit, setAudit] = useState<AuditEntry[]>([])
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
  const [busy, setBusy] = useState<string | null>(null)

  const baseUrl =
    origin ?? (typeof window !== 'undefined' ? window.location.origin : 'https://app.powerbox.email')

  const refresh = async () => {
    const [k, w, a] = await Promise.all([
      transport.listKeys().catch(() => ({ items: [] })),
      transport.listWebhooks().catch(() => ({ items: [] })),
      transport.listAudit().catch(() => ({ items: [] })),
    ])
    setKeys(k.items)
    setWebhooks(w.items)
    setAudit(a.items)
  }

  useEffect(() => {
    if (admin) void refresh()
  }, [admin])

  if (!admin) {
    return (
      <section className="card">
        <h2>
          <KeyRound size={18} /> API &amp; MCP
        </h2>
        <p className="hint">
          Only workspace admins can manage scoped API keys, webhooks, and audit logs.
        </p>
      </section>
    )
  }

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard?.writeText(value)
      toast(`Copied ${label}`)
    } catch {
      toast('Copy failed', { type: 'error' })
    }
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
            ? Math.floor(parsedCap)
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

  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        powerbox: {
          command: 'npx',
          args: ['-y', '@powerbox/mcp'],
          env: {
            POWERBOX_URL: baseUrl,
            POWERBOX_API_KEY: mintedSecret ?? 'pb_live_your_scoped_key',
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

        <Field className="settingRow">
          <FieldLabel>Key name</FieldLabel>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Support Agent or Transactional Backend"
          />
        </Field>

        <Field className="settingRow">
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

        <Field className="settingRow">
          <FieldLabel>Address scope</FieldLabel>
          <input
            type="text"
            value={addresses}
            onChange={(e) => setAddresses(e.target.value)}
            placeholder="agent@acme.dev, support@acme.dev (blank = all)"
          />
          <FieldDescription>
            Lock an agent key to dedicated mailbox addresses so it can never read personal mail.
          </FieldDescription>
        </Field>

        {mode === 'send-guarded' && (
          <>
            <Field className="settingRow">
              <FieldLabel>Recipient allowlist</FieldLabel>
              <input
                type="text"
                value={allowlist}
                onChange={(e) => setAllowlist(e.target.value)}
                placeholder="@partner.io, ops@example.com (blank = any)"
              />
            </Field>
            <Field className="settingRow">
              <FieldLabel>Daily send limit</FieldLabel>
              <input
                type="number"
                min={1}
                max={100000}
                value={maxSends}
                onChange={(e) => setMaxSends(e.target.value)}
              />
            </Field>
          </>
        )}

        <div className="settingRow">
          <Button
            className="primary"
            disabled={busy === 'create-key' || !name.trim()}
            onClick={() => void onCreateKey()}
          >
            Create API key
          </Button>
        </div>

        {mintedSecret && (
          <div className="card" role="status">
            <p className="hint">Copy this key now — it will not be shown again:</p>
            <code>{mintedSecret}</code>
            <Button
              className="ghost small"
              onClick={() => void copyText(mintedSecret, 'API key')}
            >
              <Copy size={14} /> Copy secret
            </Button>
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
                  disabled={busy === `revoke-${item.id}`}
                  onClick={() => void onRevokeKey(item)}
                >
                  Revoke {item.name}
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
          Connect Claude, Cursor, or T3 Code via local stdio (<code>@powerbox/mcp</code>) or hosted
          HTTP at <code>{baseUrl}/api/v1/mcp</code>.
        </p>
        <pre>
          <code>{mcpConfig}</code>
        </pre>
        <Button
          className="ghost small"
          onClick={() => void copyText(mcpConfig, 'MCP config')}
        >
          <Copy size={14} /> Copy MCP config
        </Button>
      </section>

      <section className="card" id="webhooks">
        <h2>
          <Webhook size={18} /> Signed webhooks
        </h2>
        <p className="hint">
          Receive HMAC-SHA256 signed POST notifications (<code>X-Powerbox-Signature</code>).
        </p>

        <Field className="settingRow">
          <FieldLabel>Webhook URL</FieldLabel>
          <input
            type="url"
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            placeholder="https://api.example.com/webhooks/powerbox"
          />
        </Field>

        <Field className="settingRow">
          <FieldLabel>Domain filter</FieldLabel>
          <input
            type="text"
            value={hookDomain}
            onChange={(e) => setHookDomain(e.target.value)}
            placeholder="acme.dev (optional)"
          />
        </Field>

        <div className="settingRow">
          <Field>
            <Checkbox checked={evReceived} onCheckedChange={(v) => setEvReceived(v === true)}>
              <CheckboxIndicator>
                <Check size={12} />
              </CheckboxIndicator>
            </Checkbox>
            <FieldLabel>mail.received</FieldLabel>
          </Field>
          <Field>
            <Checkbox checked={evSent} onCheckedChange={(v) => setEvSent(v === true)}>
              <CheckboxIndicator>
                <Check size={12} />
              </CheckboxIndicator>
            </Checkbox>
            <FieldLabel>mail.sent</FieldLabel>
          </Field>
          <Field>
            <Checkbox checked={evBounced} onCheckedChange={(v) => setEvBounced(v === true)}>
              <CheckboxIndicator>
                <Check size={12} />
              </CheckboxIndicator>
            </Checkbox>
            <FieldLabel>mail.bounced</FieldLabel>
          </Field>
        </div>

        <Button
          className="primary"
          disabled={busy === 'create-hook' || !hookUrl.trim()}
          onClick={() => void onCreateWebhook()}
        >
          Add webhook
        </Button>

        {hookSecret && (
          <div className="card" role="status">
            <p className="hint">Signing secret (save once):</p>
            <code>{hookSecret}</code>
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
                  disabled={busy === `del-hook-${w.id}`}
                  onClick={() => void onDeleteWebhook(w)}
                >
                  Delete webhook
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card" id="audit">
        <h2>
          <ShieldCheck size={18} /> API &amp; MCP audit log
        </h2>
        {audit.length === 0 ? (
          <p className="hint">No API or MCP calls recorded yet.</p>
        ) : (
          <ul className="addressRows">
            {audit.map((entry) => (
              <li key={entry.id} className="addressRow">
                <span className="addressMain">
                  <b>{entry.action}</b>
                  <small className="hint">
                    {entry.status}
                    {entry.target ? ` · ${entry.target}` : ''}
                    {entry.detail ? ` · ${entry.detail}` : ''} · {ago(entry.created_at)}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
