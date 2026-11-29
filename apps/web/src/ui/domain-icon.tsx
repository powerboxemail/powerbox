import { Globe } from 'lucide-react'
import { useState } from 'react'

/** Domains whose favicon is known missing, so the placeholder doesn't flicker. */
const missing = new Set<string>()
const loaded = new Set<string>()

/**
 * A domain's favicon, fetched through the worker. The globe shows until the
 * icon loads, and stays when the site has none.
 */
export function DomainIcon({
  domain,
  size = 18,
}: {
  domain: string
  size?: number
}) {
  const [state, setState] = useState<'loading' | 'ok' | 'missing'>(() =>
    missing.has(domain) ? 'missing' : loaded.has(domain) ? 'ok' : 'loading',
  )
  return (
    <span className="domainFavicon" style={{ width: size, height: size }}>
      {state !== 'ok' && <Globe size={size} />}
      {state !== 'missing' && (
        <img
          src={'/api/favicon?' + new URLSearchParams({ domain, v: '2' })}
          alt=""
          width={size}
          height={size}
          decoding="async"
          hidden={state !== 'ok'}
          onLoad={() => {
            loaded.add(domain)
            setState('ok')
          }}
          onError={() => {
            missing.add(domain)
            setState('missing')
          }}
        />
      )}
    </span>
  )
}

/** An email address with its domain's favicon in front. */
export function AddressWithIcon({
  address,
  size = 14,
}: {
  address: string
  size?: number
}) {
  return (
    <span className="addressWithIcon">
      <DomainIcon domain={address.split('@')[1] ?? ''} size={size} />
      <span>{address}</span>
    </span>
  )
}

/** Every address in a header field such as `Name <a@x>, b@y`. */
export const addressesIn = (field: string) => [
  ...new Set(field.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []),
]
