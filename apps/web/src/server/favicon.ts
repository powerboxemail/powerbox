import { readLimited } from '@powerbox/relay-protocol'

const MAX_HTML_BYTES = 512 * 1024
const MAX_ICON_BYTES = 512 * 1024
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; PowerboxFavicon/1.0)',
}

type Candidate = { href: string; rank: number }

/** A public hostname: no IPs, ports or single-label names like localhost. */
export const publicHost = (domain: string) =>
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
    domain,
  ) && !/\.(?:local|internal|localhost)$/.test(domain)

/** Lower is better: crisp vector icons first, the classic .ico last. */
function rank(rel: string, sizes: string, type: string) {
  if (/mask-icon/.test(rel)) return Infinity
  if (type === 'image/svg+xml' || sizes === 'any') return 0
  const size = Number(sizes.split(/\s+/)[0]?.split('x')[0]) || 0
  if (/apple-touch-icon/.test(rel)) return 2
  if (/\bicon\b/.test(rel)) return size >= 32 ? 1 : 3
  return Infinity
}

async function linkedIcons(origin: string) {
  const found: Candidate[] = []
  let res: Response
  try {
    res = await fetch(origin + '/', {
      headers: { ...HEADERS, Accept: 'text/html' },
      redirect: 'follow',
      signal: AbortSignal.timeout(6_000),
    })
  } catch {
    return found
  }
  const type = res.headers.get('content-type') || ''
  if (!res.ok || !type.includes('html')) {
    await res.body?.cancel().catch(() => {})
    return found
  }
  const html = await readLimited(res.body, MAX_HTML_BYTES)
  if (!html) return found
  const base = res.url || origin + '/'
  await new HTMLRewriter()
    .on('link[rel][href]', {
      element(el) {
        const rel = (el.getAttribute('rel') || '').toLowerCase()
        const r = rank(
          rel,
          (el.getAttribute('sizes') || '').toLowerCase(),
          (el.getAttribute('type') || '').toLowerCase(),
        )
        if (r === Infinity) return
        try {
          const href = new URL(el.getAttribute('href') || '', base)
          if (href.protocol === 'https:' || href.protocol === 'http:')
            found.push({ href: href.href, rank: r })
        } catch {
          // Unparseable href: skip it.
        }
      },
    })
    .transform(new Response(html))
    .arrayBuffer()
  return found.sort((a, b) => a.rank - b.rank)
}

async function image(url: string) {
  try {
    const res = await fetch(url, {
      headers: { ...HEADERS, Accept: 'image/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(6_000),
    })
    const type = (res.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    // Some servers send .ico files as octet-stream.
    const ok =
      /^image\/[a-z0-9.+-]+$/.test(type) ||
      (type === 'application/octet-stream' && /\.ico$/i.test(url))
    if (!res.ok || !ok) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const bytes = await readLimited(res.body, MAX_ICON_BYTES)
    if (!bytes?.byteLength) return null
    return {
      bytes,
      type: type.startsWith('image/') ? type : 'image/x-icon',
    }
  } catch {
    return null
  }
}

/**
 * A domain's favicon, fetched by the worker so the page's img-src 'self'
 * policy holds and the site never sees the reader. Only the signed-in owner
 * can ask, only for a public hostname, and only images come back.
 *
 * Sites that hide their icon (gmail.com redirects to a sign-in page) fall
 * back to DuckDuckGo's icon service, which sees the domain but not the reader.
 */
export async function favicon(domain: string) {
  const origin = 'https://' + domain
  const candidates = [
    ...[
      ...new Set([
        ...(await linkedIcons(origin)).map((c) => c.href),
        origin + '/favicon.ico',
      ]),
    ].slice(0, 4),
    `https://icons.duckduckgo.com/ip3/${domain}.ico`,
  ]
  for (const url of candidates) {
    const icon = await image(url)
    if (!icon) continue
    return new Response(icon.bytes, {
      headers: {
        'Content-Type': icon.type,
        'Cache-Control': 'private, max-age=604800',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    })
  }
  // Remembered for a day so the placeholder doesn't re-ask on every view.
  return new Response(null, {
    status: 404,
    headers: { 'Cache-Control': 'private, max-age=86400' },
  })
}
