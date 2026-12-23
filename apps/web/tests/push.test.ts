import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { sqliteStore } from '@powerbox/storage/sqlite'
import type { Settings } from '../src/server/access'
import { notifyWebPush, signVapidJwt, vapidConfig } from '../src/server/push'

function store() {
  const file = new DatabaseSync(':memory:')
  for (const name of readdirSync('migrations').sort())
    file.exec(readFileSync('migrations/' + name, 'utf8'))
  return sqliteStore(file)
}

function toBase64Url(bytes: Uint8Array) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function fromBase64Url(str: string) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4)
  return new Uint8Array(
    Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64'),
  )
}

test('VAPID ES256 JWT signs valid Web Push auth headers and prunes 410 subscriptions', async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  const pkcs8Priv = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const config = {
    publicKey: toBase64Url(rawPub),
    privateKey: toBase64Url(pkcs8Priv),
    subject: 'mailto:owner@example.com',
  }

  const jwt = await signVapidJwt(config, 'https://fcm.googleapis.com', 1_700_000_000)
  const [h, p, s] = jwt.split('.')
  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    pair.publicKey,
    fromBase64Url(s),
    new TextEncoder().encode(`${h}.${p}`),
  )
  assert.equal(verified, true)
  const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(p))) as {
    aud: string
    sub: string
    exp: number
  }
  assert.equal(claims.aud, 'https://fcm.googleapis.com')
  assert.equal(claims.sub, 'mailto:owner@example.com')
  assert.equal(claims.exp, 1_700_000_000 + 12 * 3600)

  const db = store()
  await db.run(
    "INSERT INTO push_subscriptions(id, actor, platform, endpoint, created_at) VALUES ('s1', 'owner@example.com', 'web', 'https://push.example/ok', 1), ('s2', 'owner@example.com', 'web', 'https://push.example/gone', 2), ('s3', 'owner@example.com', 'apns', 'apns-token', 3)",
  )
  const env = {
    VAPID_PUBLIC_KEY: config.publicKey,
    VAPID_PRIVATE_KEY: config.privateKey,
    VAPID_SUBJECT: config.subject,
  } as unknown as Settings
  assert.ok(vapidConfig(env))

  const sentTo: { url: string; auth: string | null }[] = []
  const res = await notifyWebPush(env, db, (async (url: string | URL, init?: RequestInit) => {
    const h = new Headers(init?.headers)
    sentTo.push({ url: String(url), auth: h.get('authorization') })
    return new Response(null, { status: String(url).endsWith('/gone') ? 410 : 201 })
  }) as typeof fetch)

  assert.deepEqual(res, { sent: 1, pruned: 1 })
  assert.equal(sentTo.length, 2)
  assert.match(sentTo[0].auth ?? '', /^vapid t=[^,]+, k=/)
  const remaining = await db.all<{ id: string }>(
    'SELECT id FROM push_subscriptions ORDER BY id',
  )
  assert.deepEqual(
    remaining.map((r) => r.id),
    ['s1', 's3'],
  )
})

test('PWA manifest and Service Worker ship valid metadata and bypass /api/*', () => {
  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8')) as {
    name: string
    display: string
    shortcuts: { url: string }[]
    icons: { purpose: string }[]
  }
  assert.equal(manifest.name, 'powerbox')
  assert.equal(manifest.display, 'standalone')
  assert.ok(manifest.shortcuts.some((s) => s.url === '/compose'))
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'))

  const sw = readFileSync('public/sw.js', 'utf8')
  assert.match(sw, /pathname\.startsWith\('\/api\/'\)/)
  assert.match(sw, /addEventListener\('push'/)
  assert.match(sw, /addEventListener\('notificationclick'/)
})
