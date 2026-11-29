// Runs after `vite build` and the server build of src/prerender.tsx.
//
// It writes the HTML of every React island into dist/index.html, so search
// engines and link previews see the whole page without running JavaScript,
// and adds structured data, robots.txt and sitemap.xml.
//
// Set SITE_URL (for example https://powerbox.example) to the address the site
// is served from. It is used for the canonical link, Open Graph URLs and the
// sitemap; without it those stay relative and no sitemap is written.

import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'dist')
const server = path.join(root, '.prerender')

const siteUrl = (process.env.SITE_URL ?? '').trim().replace(/\/+$/, '')
if (siteUrl && !/^https?:\/\/[^/]+$/.test(siteUrl)) {
  throw new Error(`SITE_URL should be an origin like https://powerbox.example, not "${siteUrl}"`)
}

const { renderIslands, faqStructuredData } = await import(
  pathToFileURL(path.join(server, 'prerender.js')).href
)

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
  name: 'Powerbox',
  description:
    'A free, open-source email inbox for the domains you own, running entirely on your own Cloudflare account.',
  applicationCategory: 'CommunicationApplication',
  operatingSystem: 'Cloudflare Workers',
  license: 'https://www.apache.org/licenses/LICENSE-2.0',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  sameAs: ['https://github.com/abura1han/powerbox'],
  ...(siteUrl ? { url: siteUrl + '/', image: siteUrl + '/og.jpg' } : {}),
}
const jsonLd = [app, faqStructuredData()]
  .map(
    (data) =>
      `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`,
  )
  .join('\n    ')
html = html.replace('</head>', () => `  ${jsonLd}\n  </head>`)

await writeFile(path.join(dist, 'index.html'), html)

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
</urlset>
`,
  )
}

await rm(server, { recursive: true, force: true })
console.log(
  `Pre-rendered ${Object.keys(renderIslands()).length} islands into dist/index.html` +
    (siteUrl ? ` for ${siteUrl}` : ' (set SITE_URL for absolute URLs and a sitemap)'),
)
