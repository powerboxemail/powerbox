import edition from '#edition'
import { z } from 'zod'
import { PERMISSIONS, type Permission } from '@powerbox/powerapps'
import { runtime, runtimeHash, templates } from '@powerbox/powerapps/bundle'
import type { Template } from '../edition'

// Read on first use, not at import: an edition may import these modules, so
// when they load the edition itself isn't ready yet.
const once = <T>(make: () => T) => {
  let value: { v: T } | undefined
  return () => (value ??= { v: make() }).v
}

/** A short, stable hash of some text (FNV-1a), for cache keys. */
export function fnv(text: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++)
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** The edition.js module every app Worker loads: the edition's, or core's empty one. */
export const editionRuntime = once(
  () => edition.apps?.runtime ?? runtime['edition.js'],
)

/** Names the runtime app Workers load, so a changed one loads fresh. */
export const runtimeTag = once(
  () => runtimeHash.slice(0, 4) + fnv(editionRuntime()),
)

/** Every permission an app may ask for: core's, then the edition's. */
export const allPermissions = once((): readonly string[] => [
  ...PERMISSIONS,
  ...(edition.apps?.permissions ?? []).filter(
    (p) => !(PERMISSIONS as readonly string[]).includes(p),
  ),
])

/** The built-in apps: core's, with the edition's replacing any with the same id, then the edition's own. */
export const allTemplates = once((): readonly Template[] => {
  const extra = edition.apps?.templates ?? []
  return [
    ...templates.map((t) => extra.find((e) => e.id === t.id) ?? t),
    ...extra.filter((e) => !templates.some((t) => t.id === e.id)),
  ]
})

/**
 * A list of permissions an app may ask for. Edition permissions are typed
 * as core's: core only stores and compares them.
 */
export const permissionList = (max = 40) =>
  z
    .array(
      z.custom<Permission>(
        (p) => typeof p === 'string' && allPermissions().includes(p),
        {
          message: 'Unknown permission.',
        },
      ),
    )
    .max(max)
