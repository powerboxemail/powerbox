import { Problem, type Settings } from './access'

/**
 * Encrypts account credentials (relay secrets, API tokens) before they reach
 * D1. The key comes from VAULT_KEY when set, otherwise BETTER_AUTH_SECRET,
 * through HKDF, so a copy of the database alone reveals nothing.
 */
const keys = new Map<string, Promise<CryptoKey>>()
const encoder = new TextEncoder()

function master(env: Settings) {
  const secret = env.VAULT_KEY || env.BETTER_AUTH_SECRET
  if (!secret || secret.length < 32)
    throw new Problem(503, 'Set BETTER_AUTH_SECRET before adding accounts.')
  return secret
}

function key(env: Settings) {
  const secret = master(env)
  let found = keys.get(secret)
  if (!found) {
    found = crypto.subtle
      .importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey'])
      .then((base) =>
        crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: encoder.encode('powerbox-vault'),
            info: encoder.encode('account-credentials-v1'),
          },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        ),
      )
    keys.set(secret, found)
  }
  return found
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const unb64 = (text: string) =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

/** `context` binds the ciphertext to its row and column. */
export async function seal(env: Settings, context: string, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
      await key(env),
      encoder.encode(value),
    ),
  )
  return 'v1.' + b64(iv) + '.' + b64(data)
}

export class VaultError extends Problem {}

export async function open(env: Settings, context: string, sealed: string) {
  const [version, iv, data] = sealed.split('.')
  try {
    if (version !== 'v1' || !iv || !data) throw new Error('format')
    return new TextDecoder().decode(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: unb64(iv),
          additionalData: encoder.encode(context),
        },
        await key(env),
        unb64(data),
      ),
    )
  } catch {
    throw new VaultError(
      500,
      'A stored credential could not be decrypted. If BETTER_AUTH_SECRET or VAULT_KEY changed, restore it, or re-enter the token and rotate the relay secret.',
    )
  }
}
