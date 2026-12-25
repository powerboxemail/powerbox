/**
 * Which inboxes are on screen, as in the address bar (`?in=`): addresses and
 * whole domains ("@acme.example"), separated by commas. Nothing means all.
 */
export const scopeParts = (scope = '') => [
  ...new Set(
    scope
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ),
]

/** Whether mail to `address` shows. */
export function inScope(scope: string | undefined, address: string) {
  const parts = scopeParts(scope)
  return (
    !parts.length ||
    parts.some((p) => (p.startsWith('@') ? address.endsWith(p) : p === address))
  )
}

/** The address on screen, when it's exactly one. */
export function oneAddress(scope?: string) {
  const [only, ...rest] = scopeParts(scope)
  return only && !rest.length && !only.startsWith('@') ? only : undefined
}

/**
 * Ticks or unticks an address or domain. A ticked domain stands for all its
 * addresses, so unticking one of them leaves the others.
 */
export function toggleScope(
  scope: string | undefined,
  value: string,
  groups: { domain: string; addresses: string[] }[],
) {
  const chosen = new Set(scopeParts(scope))
  const group = groups.find((g) => value.endsWith('@' + g.domain))
  const domain = '@' + (group?.domain ?? '')
  const addresses = group?.addresses ?? []
  if (value === domain) {
    const on = !chosen.has(domain)
    for (const a of addresses) chosen.delete(a)
    if (on) chosen.add(domain)
    else chosen.delete(domain)
  } else if (chosen.delete(domain)) {
    for (const a of addresses) if (a !== value) chosen.add(a)
  } else if (!chosen.delete(value)) {
    chosen.add(value)
    if (addresses.length > 1 && addresses.every((a) => chosen.has(a))) {
      for (const a of addresses) chosen.delete(a)
      chosen.add(domain)
    }
  }
  // In the menu's order, so the same choice is always the same link.
  const order = groups.flatMap((g) => ['@' + g.domain, ...g.addresses])
  const known = order.filter((v) => chosen.delete(v))
  return [...known, ...chosen].join(',') || undefined
}
