import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingest } from '../src/server/mail'
import { avatar, bimiLogo } from '../src/server/avatar'
import { rawMail, seedMailbox, setup } from './apps-harness'

const ME = 'hello@example.com'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>'
const PASS =
  'mx.cloudflare.net; dkim=pass; spf=pass; dmarc=pass header.from=brand.example'
const FAIL =
  'mx.cloudflare.net; dkim=none; spf=fail; dmarc=fail header.from=brand.example'

type Web = {
  gravatar?: boolean
  bimi?: { record: string; logo?: string; type?: string; on?: string }
}
const asked: string[] = []

/** Stands in for Gravatar, DNS-over-HTTPS and the brand's logo host. */
function web({ gravatar = false, bimi }: Web) {
  asked.length = 0
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    asked.push(url.hostname)
    if (url.hostname === 'gravatar.com')
      return gravatar
        ? new Response(PNG, { headers: { 'content-type': 'image/png' } })
        : new Response('', { status: 404 })
    if (url.hostname === 'cloudflare-dns.com') {
      const name = url.searchParams.get('name')
      const found =
        bimi && name === 'default._bimi.' + (bimi.on ?? 'brand.example')
      return Response.json({
        Answer: found ? [{ type: 16, data: `"${bimi.record}"` }] : [],
      })
    }
    if (url.hostname === 'logo.brand.example')
      return new Response(bimi?.logo ?? SVG, {
        headers: { 'content-type': bimi?.type ?? 'image/svg+xml' },
      })
    return new Response('', { status: 404 })
  }) as typeof fetch
}

async function mailbox(auth: string, from = 'news@brand.example') {
  const h = setup()
  await seedMailbox(h.db)
  await ingest(
    h.env,
    {
      from,
      to: ME,
      raw: rawMail({
        from,
        subject: 'Hi',
        headers: { 'Authentication-Results': auth },
      }),
    },
    'home',
    h.rt,
  )
  return h
}

const RECORD = 'v=BIMI1; l=https://logo.brand.example/logo.svg; a='

test('a BIMI record gives its https logo, and nothing else counts', () => {
  assert.equal(bimiLogo(RECORD), 'https://logo.brand.example/logo.svg')
  assert.equal(bimiLogo('v=BIMI1; l=http://logo.brand.example/logo.svg'), null)
  assert.equal(bimiLogo('v=spf1 include:example.com'), null)
  assert.equal(bimiLogo('v=BIMI1; l='), null)
})

test('a sender whose mail passed DMARC shows their Gravatar photo first', async () => {
  const h = await mailbox(PASS)
  try {
    web({ gravatar: true, bimi: { record: RECORD } })
    const res = await avatar(h.env, h.db, 'news@brand.example')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/)
    assert.deepEqual(asked, ['gravatar.com'])
  } finally {
    h.file.close()
  }
})

test('without a photo the domain’s BIMI logo shows, from the organisation if need be', async () => {
  const h = await mailbox(PASS, 'news@mail.brand.example')
  try {
    web({ bimi: { record: RECORD } })
    const res = await avatar(h.env, h.db, 'news@mail.brand.example')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/svg+xml')
    assert.equal(await res.text(), SVG)
  } finally {
    h.file.close()
  }
})

test('a logo that isn’t an SVG, or is too big, is not shown', async () => {
  const h = await mailbox(PASS)
  try {
    web({
      bimi: { record: RECORD, logo: '<html>hello</html>', type: 'text/html' },
    })
    assert.equal((await avatar(h.env, h.db, 'news@brand.example')).status, 404)
    web({ bimi: { record: RECORD, logo: '<svg>' + 'x'.repeat(70_000) } })
    assert.equal((await avatar(h.env, h.db, 'news@brand.example')).status, 404)
    // An SVG sent as text still counts.
    web({ bimi: { record: RECORD, type: 'text/plain' } })
    assert.equal((await avatar(h.env, h.db, 'news@brand.example')).status, 200)
  } finally {
    h.file.close()
  }
})

test('mail that failed DMARC, or a sender never seen, gets initials and no lookups', async () => {
  const h = await mailbox(FAIL)
  try {
    web({ gravatar: true, bimi: { record: RECORD } })
    assert.equal((await avatar(h.env, h.db, 'news@brand.example')).status, 404)
    assert.equal((await avatar(h.env, h.db, 'stranger@brand.example')).status, 404)
    assert.deepEqual(asked, [])
  } finally {
    h.file.close()
  }
})

test('a DMARC pass claimed by the sender rather than Cloudflare doesn’t count', async () => {
  const h = await mailbox('evil.example; dmarc=pass header.from=brand.example')
  try {
    web({ gravatar: true })
    assert.equal((await avatar(h.env, h.db, 'news@brand.example')).status, 404)
  } finally {
    h.file.close()
  }
})
