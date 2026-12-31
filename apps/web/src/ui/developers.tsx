import { Button } from '@ui-sdk/react/button'
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { Check, KeyRound, Terminal, Webhook } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import {
  DEFAULT_MCP_SETTINGS,
  defaultKeyPermissions,
  MCP_CAPABILITIES,
  modeAllowsCapability,
  resolveKeyPermissions,
  type ApiKeyMode,
  type McpCapability,
  type McpKeyPermissions,
  type McpWorkspaceSettings,
} from '../mcp-permissions'
import type { Contact, DomainSummary, Identity, WorkspaceSettings } from '../model'
import { CopyBlock } from './accounts'
import { ago } from './data'
import { SuggestInput, type Suggestion } from './suggest-input'
import { toast } from './toast'

export type { ApiKeyMode, McpKeyPermissions, McpWorkspaceSettings }

export type ApiKeyItem = {
  id: string
  name: string
  prefix: string
  mode: ApiKeyMode
  addresses: string[] | null
  recipientAllowlist: string[] | null
  maxSendsPerDay: number | null
  mcpPermissions?: McpKeyPermissions | null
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
    mcpPermissions?: McpKeyPermissions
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
  getMcpSettings?: () => Promise<McpWorkspaceSettings>
  updateMcpSettings?: (
    patch: Partial<McpWorkspaceSettings>,
  ) => Promise<McpWorkspaceSettings>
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
  getMcpSettings: () =>
    api<WorkspaceSettings>('workspace/settings').then(
      (s) => s.mcp ?? { ...DEFAULT_MCP_SETTINGS },
    ),
  updateMcpSettings: (patch) =>
    api<WorkspaceSettings>('workspace/settings', { mcp: patch }).then(
      (s) => s.mcp ?? { ...DEFAULT_MCP_SETTINGS, ...patch },
    ),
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

const KEY_CAP_OPTIONS: {
  key: McpCapability
  label: string
  appsOnly?: boolean
}[] = [
  { key: 'attachments', label: 'Read attachments' },
  { key: 'otp', label: 'Extract codes & links' },
  { key: 'drafts', label: 'Manage drafts' },
  { key: 'triage', label: 'Triage conversations' },
  { key: 'destructive', label: 'Trash & delete drafts' },
  { key: 'send', label: 'Send & schedule mail' },
  { key: 'knowledge', label: 'Search app knowledge', appsOnly: true },
]

const WORKSPACE_MCP_TOGGLES: {
  key: Exclude<keyof McpWorkspaceSettings, 'enabled'>
  label: string
  description: string
  appsOnly?: boolean
}[] = [
  {
    key: 'allowAttachments',
    label: 'Attachment reading',
    description: 'Let MCP agents inspect text, CSV, image, and PDF/Office attachments.',
  },
  {
    key: 'allowTriage',
    label: 'Thread triage',
    description: 'Allow archiving, labeling, snoozing, starring, muting, and assigning threads.',
  },
  {
    key: 'allowDestructive',
    label: 'Trash and draft deletion',
    description: 'Allow moving mail to Trash, reporting spam, and deleting saved drafts.',
  },
  {
    key: 'allowOtp',
    label: 'OTP and link polling',
    description: 'Extract verification codes and magic links, with optional short-polling.',
  },
  {
    key: 'allowKnowledge',
    label: 'App knowledge search',
    description: 'Let MCP agents search indexed Powerapp knowledge bases for context.',
    appsOnly: true,
  },
]

function summarizeKeyCapabilities(item: ApiKeyItem, apps: boolean): string {
  const resolved = resolveKeyPermissions(item.mode, item.mcpPermissions)
  const enabled = MCP_CAPABILITIES.filter(
    (c) => (apps || c !== 'knowledge') && resolved[c],
  )
  return enabled.length ? enabled.join(', ') : 'basic read only'
}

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
  apps = false,
  initialMcpSettings,
  origin,
  transport = defaultTransport,
}: {
  admin: boolean
  /** This workspace's addresses and domains, to suggest. */
  identities?: readonly Pick<Identity, 'address' | 'display_name'>[]
  domains?: readonly Pick<DomainSummary, 'name'>[]
  apps?: boolean
  initialMcpSettings?: McpWorkspaceSettings
  origin?: string
  transport?: DevelopersTransport
}) {
  const [keys, setKeys] = useState<ApiKeyItem[]>([])
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([])
  const [mcpSettings, setMcpSettings] = useState<McpWorkspaceSettings>(
    initialMcpSettings ?? { ...DEFAULT_MCP_SETTINGS },
  )
  const [name, setName] = useState('')
  const [mode, setMode] = useState<ApiKeyMode>('draft-only')
  const [keyCaps, setKeyCaps] = useState<Record<McpCapability, boolean>>(() =>
    defaultKeyPermissions('draft-only'),
  )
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
    const [k, w, m] = await Promise.all([
      transport.listKeys().catch(() => ({ items: [] })),
      transport.listWebhooks().catch(() => ({ items: [] })),
      transport.getMcpSettings?.().catch(() => null) ?? Promise.resolve(null),
    ])
    setKeys(k.items)
    setWebhooks(w.items)
    if (m) setMcpSettings(m)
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
          Only workspace admins can manage scoped API keys, MCP permissions, and webhooks.
        </p>
      </section>
    )
  }

  const onModeChange = (next: ApiKeyMode) => {
    setMode(next)
    setKeyCaps(defaultKeyPermissions(next))
  }

  const onToggleMcpSetting = async (
    key: keyof McpWorkspaceSettings,
    checked: boolean,
  ) => {
    const prev = mcpSettings
    const optimistic = { ...mcpSettings, [key]: checked }
    setMcpSettings(optimistic)
    setBusy(`mcp-${key}`)
    try {
      const updated =
        (await transport.updateMcpSettings?.({ [key]: checked })) ?? optimistic
      setMcpSettings(updated)
      toast('MCP settings saved')
    } catch (err) {
      setMcpSettings(prev)
      toast((err as Error).message, { type: 'error' })
    } finally {
      setBusy(null)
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
      const mcpPermissions: McpKeyPermissions = {}
      for (const cap of MCP_CAPABILITIES) {
        if (modeAllowsCapability(mode, cap) && (apps || cap !== 'knowledge')) {
          mcpPermissions[cap] = keyCaps[cap]
        }
      }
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
        mcpPermissions,
      })
      setMintedSecret(res.secret)
      setName('')
      setAddresses('')
      setAllowlist('')
      setKeyCaps(defaultKeyPermissions(mode))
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

  const visibleKeyCaps = KEY_CAP_OPTIONS.filter(
    (opt) => (!opt.appsOnly || apps) && modeAllowsCapability(mode, opt.key),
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
            onValueChange={(v) => v && onModeChange(v as ApiKeyMode)}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="read-only">Read-only</SegmentedControlItem>
            <SegmentedControlItem value="draft-only">Draft-only</SegmentedControlItem>
            <SegmentedControlItem value="send-guarded">Send-guarded</SegmentedControlItem>
          </SegmentedControl>
        </Field>

        <div className="mcpCapsGroup">
          <span className="mcpCapsTitle">MCP capabilities</span>
          <p className="hint">
            Choose which MCP tools this key may invoke. Workspace MCP settings also cap every key.
          </p>
          <div className="checkboxRow" role="group" aria-label="MCP capabilities">
            {visibleKeyCaps.map((opt) => (
              <Field key={opt.key} className="checkField">
                <Checkbox
                  checked={keyCaps[opt.key]}
                  onCheckedChange={(v) =>
                    setKeyCaps((prev) => ({ ...prev, [opt.key]: v === true }))
                  }
                >
                  <CheckboxIndicator>
                    <Check size={12} />
                  </CheckboxIndicator>
                </Checkbox>
                <FieldLabel>{opt.label}</FieldLabel>
              </Field>
            ))}
          </div>
        </div>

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
                    {` · MCP: ${summarizeKeyCapabilities(item, apps)}`}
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
          Control what AI agents connected over MCP can do across this workspace.
          Disabling a capability here blocks it for every API key immediately.
        </p>

        <div className="mcpSettingsList">
          <Field className="toggleRow">
            <span>
              <FieldLabel>Enable MCP server</FieldLabel>
              <FieldDescription>
                Accept JSON-RPC tool, resource, and prompt requests at <code>/api/v1/mcp</code>.
              </FieldDescription>
            </span>
            <Switch
              checked={mcpSettings.enabled}
              disabled={busy === 'mcp-enabled'}
              onCheckedChange={(checked) =>
                void onToggleMcpSetting('enabled', checked)
              }
            >
              <SwitchThumb />
            </Switch>
          </Field>

          {WORKSPACE_MCP_TOGGLES.filter((t) => !t.appsOnly || apps).map((t) => (
            <Field key={t.key} className="toggleRow">
              <span>
                <FieldLabel>{t.label}</FieldLabel>
                <FieldDescription>{t.description}</FieldDescription>
              </span>
              <Switch
                checked={mcpSettings[t.key]}
                disabled={!mcpSettings.enabled || busy === `mcp-${t.key}`}
                onCheckedChange={(checked) =>
                  void onToggleMcpSetting(t.key, checked)
                }
              >
                <SwitchThumb />
              </Switch>
            </Field>
          ))}
        </div>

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
