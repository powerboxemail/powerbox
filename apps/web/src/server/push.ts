/**
 * Pure Web Crypto RFC 8292 VAPID Web Push dispatcher for new inbox mail.
 * Sends privacy-preserving wake-up push signals (no message body in cleartext)
 * and automatically prunes expired 404/410 push endpoints.
 */
import type { Store } from '@powerbox/storage'
import edition from '#edition'
import type { Settings } from './access'
import { getWorkspaceSettings, memberEmailsForAddress } from './access-scope'
import { currentMember } from './member'

const enc = new TextEncoder()

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export type VapidConfig = {
  publicKey: string
  privateKey: string
  subject: string
}

export function vapidConfig(env: Settings): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim()
  const privateKey = env.VAPID_PRIVATE_KEY?.trim()
  if (!publicKey || !privateKey) return null
  const subject =
    env.VAPID_SUBJECT?.trim() ||
    (env.OWNER_EMAIL ? `mailto:${env.OWNER_EMAIL}` : 'mailto:postmaster@powerbox.email')
  return { publicKey, privateKey, subject }
}

/**
 * Signs an RFC 8292 VAPID ES256 JWT for a push service origin (`aud`).
 * Accepts `privateKey` as base64url raw 32-byte P-256 scalar `d` or PKCS8 base64url.
 */
export async function signVapidJwt(
  config: VapidConfig,
  audience: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = toBase64Url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const payload = toBase64Url(
    enc.encode(
      JSON.stringify({
        aud: audience,
        exp: nowSec + 12 * 3600,
        sub: config.subject,
      }),
    ),
  )
  const unsigned = `${header}.${payload}`

  const pubBytes = fromBase64Url(config.publicKey)
  const privBytes = fromBase64Url(config.privateKey)
  let key: CryptoKey
  if (pubBytes.length === 65 && pubBytes[0] === 0x04 && privBytes.length === 32) {
    key = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'EC',
        crv: 'P-256',
        x: toBase64Url(pubBytes.subarray(1, 33)),
        y: toBase64Url(pubBytes.subarray(33, 65)),
        d: toBase64Url(privBytes),
      },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
  } else {
    key = await crypto.subtle.importKey(
      'pkcs8',
      privBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
  }
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      enc.encode(unsigned),
    ),
  )
  return `${unsigned}.${toBase64Url(sig)}`
}

/**
 * Sends VAPID Web Push wake-up requests to registered Web Push endpoints that
 * have access to `address` (or all subscribers when unrestricted / self-hosted).
 */
export async function notifyWebPush(
  env: Settings,
  db: Store,
  addressOrFetcher?: string | typeof fetch,
  fetcherArg?: typeof fetch,
): Promise<{ sent: number; pruned: number }> {
  const address =
    typeof addressOrFetcher === 'string' ? addressOrFetcher : undefined
  const fetcher: typeof fetch =
    typeof addressOrFetcher === 'function'
      ? addressOrFetcher
      : (fetcherArg ?? fetch)
  const config = vapidConfig(env)
  if (!config) return { sent: 0, pruned: 0 }

  const subs = await db.all<{ id: string; actor: string; endpoint: string }>(
    "SELECT id, actor, endpoint FROM push_subscriptions WHERE platform='web'",
  )
  if (!subs.length) return { sent: 0, pruned: 0 }

  let allowedActors: Set<string> | null = null
  if (address && edition.member) {
    const [settings, explicit] = await Promise.all([
      getWorkspaceSettings(db),
      memberEmailsForAddress(db, address),
    ])
    allowedActors = new Set(explicit)
    if (settings.adminMailboxAccess === 'all') {
      const checked = new Set<string>()
      for (const sub of subs) {
        const email = sub.actor.toLowerCase()
        if (allowedActors.has(email) || checked.has(email)) continue
        checked.add(email)
        const member = await currentMember(email, env).catch(() => null)
        if (member?.admin) allowedActors.add(email)
      }
    }
  }

  let sent = 0
  let pruned = 0
  for (const sub of subs) {
    if (allowedActors && !allowedActors.has(sub.actor.toLowerCase())) continue
    let origin: string
    try {
      origin = new URL(sub.endpoint).origin
    } catch {
      continue
    }
    try {
      const jwt = await signVapidJwt(config, origin)
      const res = await fetcher(sub.endpoint, {
        method: 'POST',
        headers: {
          TTL: '86400',
          Urgency: 'normal',
          Authorization: `vapid t=${jwt}, k=${config.publicKey}`,
        },
        signal: AbortSignal.timeout(5_000),
      })
      if (res.status === 404 || res.status === 410) {
        await db.run('DELETE FROM push_subscriptions WHERE id=?', sub.id)
        pruned++
      } else if (res.ok || res.status === 201) {
        sent++
      }
    } catch {
      // Never fail mail delivery when a push service is unreachable.
    }
  }
  return { sent, pruned }
}
