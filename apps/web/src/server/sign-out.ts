import type { Store } from '@powerbox/storage'

/**
 * Signs a person out of every native app, CLI and other device: their device
 * tokens stop working, and so do sign-in codes not used yet. For when their
 * password is reset, since whoever knew the old one may hold a token.
 *
 * It imports nothing from the edition, so an edition's own sign-in code can
 * use it.
 */
export async function signOutDevices(
  db: Store,
  email: string,
  now = Date.now(),
) {
  await db.run(
    'UPDATE device_codes SET used_at=? WHERE lower(user_email)=lower(?) AND used_at IS NULL',
    now,
    email,
  )
  return db.run(
    'UPDATE device_tokens SET revoked_at=? WHERE lower(user_email)=lower(?) AND revoked_at IS NULL',
    now,
    email,
  )
}
