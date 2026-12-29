import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  adaptDarkDocument,
  contrastRatio,
  luminance,
  parseColor,
  rewriteColorSchemeMedia,
  type DarkPalette,
} from '../src/ui/dark-mail'

const DARK_PALETTE: DarkPalette = {
  bg: 'oklch(0.205 0.014 275)',
  surface2: 'oklch(0.25 0.014 275)',
  text: 'oklch(0.96 0.0056 275)',
  muted: 'oklch(0.78 0.0112 275)',
  link: 'oklch(0.78 0.14 275)',
  border: 'oklch(0.29 0.0168 275)',
  rule: 'oklch(0.42 0.0196 275)',
}

test('parseColor parses rgb, rgba, hex, hsl, oklch, oklab, color(srgb) and transparent', () => {
  assert.deepEqual(parseColor('rgb(255, 255, 255)'), {
    r: 255,
    g: 255,
    b: 255,
    a: 1,
  })
  assert.deepEqual(parseColor('rgba(0, 0, 0, 0.5)'), {
    r: 0,
    g: 0,
    b: 0,
    a: 0.5,
  })
  assert.deepEqual(parseColor('#7c5cfa'), { r: 124, g: 92, b: 250, a: 1 })
  assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 })
  assert.deepEqual(parseColor('transparent'), { r: 0, g: 0, b: 0, a: 0 })
  assert.deepEqual(parseColor('color(srgb 1 0.5 0 / 0.8)'), {
    r: 255,
    g: 128,
    b: 0,
    a: 0.8,
  })

  const surface = parseColor('oklch(0.205 0.014 275)')
  assert.ok(surface)
  assert.ok(luminance(surface) < 0.05, 'dark oklch surface has low luminance')

  const lightText = parseColor('oklch(0.96 0.0056 275)')
  assert.ok(lightText)
  assert.ok(luminance(lightText) > 0.8, 'light oklch text has high luminance')

  const oklab = parseColor('oklab(0.5 0.1 -0.1)')
  assert.ok(oklab)
  assert.equal(oklab.a, 1)
})

test('rewriteColorSchemeMedia activates only the chosen scheme inside style tags', () => {
  const html = `
    <style>
      .card { background: #fff; color: #111; }
      @media (prefers-color-scheme: dark) {
        .card { background: #141418; color: #eee; }
      }
      @media screen and (prefers-color-scheme: light) {
        .card { border-color: #ccc; }
      }
    </style>
    <p>Example text mentioning (prefers-color-scheme: dark) stays untouched.</p>
  `
  const dark = rewriteColorSchemeMedia(html, 'dark')
  assert.match(dark, /@media \(min-width: 0px\)/)
  assert.match(dark, /@media screen and \(min-width: 999999px\)/)
  assert.ok(
    dark.includes(
      'Example text mentioning (prefers-color-scheme: dark) stays untouched.',
    ),
  )

  const light = rewriteColorSchemeMedia(html, 'light')
  assert.match(light, /@media \(min-width: 999999px\)/)
  assert.match(light, /@media screen and \(min-width: 0px\)/)
})

test('adaptDarkDocument adapts light newsletter templates while preserving brand buttons and dark mail', () => {
  const dom = new JSDOM(`<!doctype html><html><body style="background-color: rgb(255, 255, 255); color: rgb(54, 55, 55)">
    <div id="outer" style="background-color: rgb(255, 255, 255)">
      <div id="promo" style="background-color: rgb(247, 247, 247); border: 1px solid rgb(124, 92, 250)">
        <p id="promo-text" style="color: rgb(34, 34, 34)">Send the gift of ByteByteGo</p>
        <a id="cta" href="https://example.com" style="background-color: rgb(124, 92, 250); color: rgb(255, 255, 255)">Send a gift</a>
      </div>
      <h1 id="heading" style="color: rgb(54, 55, 55)">EP237: Top AI Lab Model Families</h1>
      <p id="muted" style="color: rgba(0, 0, 0, 0.54)">DEC 19</p>
      <a id="link" href="https://example.com" style="color: rgb(11, 87, 208)">Subscribe here</a>
      <div id="callout" style="background-color: rgb(232, 240, 254); color: rgb(31, 35, 40); border: 1px solid rgb(229, 229, 229)">Note</div>
      <div id="already-dark" style="background-color: rgb(13, 17, 23); color: rgb(230, 237, 243)">Native dark block</div>
      <div id="grad" style="background-image: linear-gradient(rgb(255, 255, 255), rgb(240, 240, 240))">Grad</div>
      <div id="photo" style="background-image: url('/api/image?u=x'); color: rgb(255, 255, 255)">Over photo</div>
      <hr id="divider" style="background-color: rgb(229, 229, 229)">
      <img id="matte" src="/api/inline?cid=1" style="background-color: rgb(255, 255, 255)">
      <details data-pb-fold-bar=""><summary data-pb-fold="">•••</summary></details>
      <div id="folded" data-pb-folded="" style="display: none; background-color: rgb(255, 255, 255); color: rgb(0, 0, 0)">Old reply</div>
    </div>
  </body></html>`)

  const { document } = dom.window
  adaptDarkDocument(document, DARK_PALETTE)
  assert.equal(document.documentElement.getAttribute('data-pb-ready'), '')

  const surface = parseColor(DARK_PALETTE.bg)!
  const surfaceY = luminance(surface)

  // White outer background adapts to dark surface.
  const outerBg = parseColor(
    document.getElementById('outer')!.style.backgroundColor,
  )!
  assert.ok(luminance(outerBg) < 0.05)

  // Off-white card adapts to slightly elevated dark surface, preserving violet border.
  const promoEl = document.getElementById('promo')!
  const promoBg = parseColor(promoEl.style.backgroundColor)!
  assert.ok(luminance(promoBg) < 0.08)
  assert.notDeepEqual(promoBg, outerBg)
  assert.equal(promoEl.style.borderTopColor, 'rgb(124, 92, 250)')

  // Saturated purple CTA button and its white text stay intact.
  const cta = document.getElementById('cta')!
  assert.equal(cta.style.backgroundColor, 'rgb(124, 92, 250)')
  assert.equal(cta.style.color, 'rgb(255, 255, 255)')

  // Dark heading, semi-transparent muted text, and dark blue link all achieve >= 4.5 contrast.
  for (const id of ['heading', 'muted', 'link']) {
    const fg = parseColor(document.getElementById(id)!.style.color)!
    assert.ok(
      contrastRatio(luminance(fg), surfaceY) >= 4.5,
      `${id} contrast should be >= 4.5`,
    )
  }

  // Light pastel callout becomes a dark tinted surface with readable text and muted dark border.
  const callout = document.getElementById('callout')!
  const calloutBg = parseColor(callout.style.backgroundColor)!
  const calloutFg = parseColor(callout.style.color)!
  const calloutBorder = parseColor(callout.style.borderTopColor)!
  assert.ok(luminance(calloutBg) < 0.08)
  assert.ok(calloutBg.b > calloutBg.r, 'blue hue preserved in dark tint')
  assert.ok(contrastRatio(luminance(calloutFg), luminance(calloutBg)) >= 4.5)
  assert.ok(luminance(calloutBorder) < 0.25)

  // Already-dark email section stays completely untouched.
  const darkBlock = document.getElementById('already-dark')!
  assert.equal(darkBlock.style.backgroundColor, 'rgb(13, 17, 23)')
  assert.equal(darkBlock.style.color, 'rgb(230, 237, 243)')

  // Light linear gradient stops are darkened.
  const grad = document.getElementById('grad')!.style.backgroundImage
  assert.ok(!grad.includes('255, 255, 255'))

  // Background photo and its overlay text are left untouched.
  const photo = document.getElementById('photo')!
  assert.equal(photo.style.color, 'rgb(255, 255, 255)')

  // Divider stays subtly visible rather than disappearing into the background.
  const dividerBg = parseColor(
    document.getElementById('divider')!.style.backgroundColor,
  )!
  assert.ok(luminance(dividerBg) > surfaceY)

  // Explicit image backing stays white so transparent black logos/barcodes stay visible.
  assert.equal(
    document.getElementById('matte')!.style.backgroundColor,
    'rgb(255, 255, 255)',
  )

  // Folded quotes (initially display: none) are still adapted so unfolding reveals dark colours.
  const folded = document.getElementById('folded')!
  assert.ok(luminance(parseColor(folded.style.backgroundColor)!) < 0.05)
  assert.ok(
    contrastRatio(luminance(parseColor(folded.style.color)!), surfaceY) >= 4.5,
  )

  dom.window.close()
})
