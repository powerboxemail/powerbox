// Runs after `vite build` and the server build of src/prerender.tsx.
//
// It writes the HTML of every React island into dist/index.html, so search
// engines and link previews see the whole page without running JavaScript,
// and adds structured data, robots.txt and sitemap.xml.
//
// SITE_URL is the address the site is served from, https://powerbox.email by
// default. It is used for the canonical link, Open Graph URLs and the sitemap;
// set it to an empty string to keep those relative and skip the sitemap.

import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'dist')
const server = path.join(root, '.prerender')

const siteUrl = (process.env.SITE_URL ?? 'https://powerbox.email').trim().replace(/\/+$/, '')
if (siteUrl && !/^https?:\/\/[^/]+$/.test(siteUrl)) {
  throw new Error(`SITE_URL should be an origin like https://powerbox.example, not "${siteUrl}"`)
}

const {
  renderIslands,
  renderChangelog,
  parseGithubReleases,
  mergeReleases,
} = await import(pathToFileURL(path.join(server, 'prerender.js')).href)

async function loadChangelogReleases() {
  if (process.env.SKIP_GITHUB_RELEASES === '1') return mergeReleases([])
  const repo = (process.env.GITHUB_RELEASES_REPO ?? 'powerboxemail/powerbox').trim()
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'powerbox-marketing-build',
    ...(process.env.GITHUB_TOKEN
      ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
      : {}),
  }
  try {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/releases?per_page=30`,
      { headers, signal: AbortSignal.timeout(4000) },
    )
    if (!res.ok) return mergeReleases([])
    const payload = await res.json()
    const github = Array.isArray(payload) ? parseGithubReleases(payload) : []
    return mergeReleases(github)
  } catch {
    return mergeReleases([])
  }
}

let html = await readFile(path.join(dist, 'index.html'), 'utf8')

for (const [id, markup] of Object.entries(renderIslands())) {
  const empty = `<div id="${id}"></div>`
  if (!html.includes(empty)) throw new Error(`index.html has no empty ${empty} to fill`)
  html = html.replace(empty, () => `<div id="${id}">${markup}</div>`)
}

html = html.replaceAll('__SITE_URL__', siteUrl)

const app = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'powerbox',
  description:
    'A free, open-source email inbox for the domains you own, running entirely on your own Cloudflare account.',
  applicationCategory: 'CommunicationApplication',
  operatingSystem: 'Cloudflare Workers',
  license: 'https://www.apache.org/licenses/LICENSE-2.0',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  sameAs: ['https://github.com/powerboxemail/powerbox'],
  ...(siteUrl ? { url: siteUrl + '/', image: siteUrl + '/og.jpg' } : {}),
}
const jsonLd = `<script type="application/ld+json">${JSON.stringify(app).replace(/</g, '\\u003c')}</script>`
html = html.replace('</head>', () => `  ${jsonLd}\n  </head>`)

await writeFile(path.join(dist, 'index.html'), html)

const releases = await loadChangelogReleases()
const changelogPath = path.join(dist, 'changelog', 'index.html')
let changelogHtml = await readFile(changelogPath, 'utf8')
const emptyChangelog = '<div id="changelog-root"></div>'
if (!changelogHtml.includes(emptyChangelog)) {
  throw new Error('changelog/index.html has no empty changelog-root to fill')
}
const embeddedData = `<script id="changelog-data" type="application/json">${JSON.stringify(releases).replace(/</g, '\\u003c')}</script>`
changelogHtml = changelogHtml
  .replace(
    emptyChangelog,
    () => `<div id="changelog-root">${renderChangelog(releases)}</div>\n      ${embeddedData}`,
  )
  .replaceAll('__SITE_URL__', siteUrl)
await writeFile(changelogPath, changelogHtml)

await writeFile(
  path.join(dist, 'robots.txt'),
  'User-agent: *\nAllow: /\n' + (siteUrl ? `\nSitemap: ${siteUrl}/sitemap.xml\n` : ''),
)
if (siteUrl) {
  const today = new Date().toISOString().slice(0, 10)
  await writeFile(
    path.join(dist, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${siteUrl}/</loc>
    <lastmod>${today}</lastmod>
  </url>
  <url>
    <loc>${siteUrl}/changelog</loc>
    <lastmod>${today}</lastmod>
  </url>
</urlset>
`,
  )
}

await rm(server, { recursive: true, force: true })
console.log(
  `Pre-rendered ${Object.keys(renderIslands()).length} islands into dist/index.html` +
    (siteUrl ? ` for ${siteUrl}` : ' (set SITE_URL for absolute URLs and a sitemap)'),
)
