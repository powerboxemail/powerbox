import { cleanCss, decodeEntities } from '../html'

/**
 * Cleans what an app draws itself (a card's `view`) before it leaves the
 * server. An allowlist, like the one for mail, but for small interfaces: SVG
 * and form fields are fine; links, scripts, frames and anything that loads
 * something are not.
 *
 * The browser then shows it in a frame that can't run scripts, under a policy
 * that loads nothing (see ui/app-view.tsx). powerbox itself watches the frame
 * for clicks on `data-command` and `data-message`. Without scripts an app has
 * no way to send what it shows anywhere, so drawing needs no permission.
 */

const DROP = new Set(
  'script noscript iframe frame frameset noframes object embed noembed applet param math template video audio source track canvas dialog portal fencedframe title meta link base slot xml xmp plaintext marquee map area foreignobject animate animatetransform animatemotion set use image feimage filter'.split(' '),
)

const ALLOWED = new Set(
  (
    'a abbr article aside b bdi blockquote br button caption code col colgroup dd del details dfn div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i img input ins kbd label legend li main mark meter nav ol optgroup option output p pre progress q s samp section select small span strong style sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr ' +
    'svg g path rect circle ellipse line polyline polygon text tspan title desc defs lineargradient radialgradient stop clippath mask pattern marker'
  ).split(' '),
)

const ATTRIBUTES = new Set(
  (
    'class id style title role dir lang tabindex colspan rowspan scope datetime open start reversed span width height alt src ' +
    'for name value type placeholder min max step maxlength rows cols checked selected disabled readonly required multiple label low high optimum inputmode ' +
    'data-command data-args data-confirm data-message data-tone ' +
    'viewbox preserveaspectratio d x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy points transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit opacity clip-path clip-rule mask offset stop-color stop-opacity gradientunits gradienttransform spreadmethod patternunits patterntransform text-anchor dominant-baseline font-size font-weight pathlength vector-effect marker-start marker-mid marker-end markerwidth markerheight refx refy orient'
  ).split(' '),
)

/** Only fields that take ordinary input. Never one that asks for a password. */
const INPUTS = new Set(['text', 'search', 'number', 'range', 'date', 'time', 'month', 'week', 'checkbox', 'radio', 'color', 'email', 'tel', 'url'])
const COMMAND = ['data-command', 'data-args', 'data-confirm']
const FIELDS = new Set(['input', 'select', 'textarea'])
const IMAGE = /^data:image\/(?:png|gif|jpe?g|webp);base64,[a-z0-9+/=\s]+$/i
/** Something to point at that isn't a part of the drawing itself. */
const OUTSIDE = /url\s*\(\s*['"]?\s*(?!#)/i

const attributesOf = (el: { attributes: unknown }) => [...(el.attributes as Iterable<[string, string]>)]

export async function viewHtml(html: string) {
  let css = ''
  /** A form's own command, until a button in it takes it over. */
  let form: [string, string][] = []
  const options = { mode: 'display' as const }
  const out = await new HTMLRewriter()
    .on('*', {
      async element(el) {
        const tag = el.tagName.toLowerCase()
        // A drawing's own <title> is its tooltip; a page's isn't ours to set.
        if (DROP.has(tag) && tag !== 'title') return void el.remove()
        if (!ALLOWED.has(tag)) return void el.removeAndKeepContent()
        for (const [name, raw] of attributesOf(el)) {
          const n = name.toLowerCase()
          if (!(ATTRIBUTES.has(n) || /^aria-[a-z]+$/.test(n)) || (n !== 'style' && OUTSIDE.test(decodeEntities(raw)))) el.removeAttribute(name)
        }
        if (tag === 'style') {
          for (const [name] of attributesOf(el)) el.removeAttribute(name)
          return
        }
        const style = el.getAttribute('style')
        if (style !== null) {
          const clean = (await cleanCss(decodeEntities(style), options)).trim()
          if (clean) el.setAttribute('style', clean.replace(/&/g, '&amp;'))
          else el.removeAttribute('style')
        }
        if (tag !== 'img') el.removeAttribute('src')
        else if (!IMAGE.test((el.getAttribute('src') ?? '').trim())) return void el.remove()
        // A name anywhere else could stand in for the document's own properties.
        if (!FIELDS.has(tag)) el.removeAttribute('name')
        if (tag === 'form') {
          // A form can't be chosen, only its button can: that gets its command.
          form = COMMAND.flatMap((n) => (el.hasAttribute(n) ? [[n, el.getAttribute(n)!] as [string, string]] : []))
          for (const [n] of form) el.removeAttribute(n)
          if (!form.some(([n]) => n === 'data-command')) form = []
          el.onEndTag((end) => {
            if (form.length) end.before(`<button type="button" class="sr-only" ${form.map(([n, v]) => `${n}="${v.replace(/"/g, '&quot;')}"`).join(' ')}>Save</button>`, { html: true })
            form = []
          })
        }
        if (tag === 'button') {
          el.setAttribute('type', 'button')
          if (!el.hasAttribute('data-command') && !el.hasAttribute('data-message')) for (const [n, v] of form.splice(0)) el.setAttribute(n, v)
        }
        if (tag === 'input') {
          const type = (el.getAttribute('type') ?? 'text').trim().toLowerCase()
          if (!INPUTS.has(type)) return void el.remove()
          el.setAttribute('type', type)
        } else if (!['button', 'ol', 'ul', 'li'].includes(tag)) el.removeAttribute('type')
        // The browser doesn't offer saved names, cards or addresses to apps.
        if (FIELDS.has(tag)) el.setAttribute('autocomplete', 'off')
        // Whatever works like a button can be reached and used like one.
        else if (tag !== 'button' && tag !== 'summary' && (el.hasAttribute('data-command') || el.hasAttribute('data-message'))) {
          el.setAttribute('tabindex', '0')
          if (!el.hasAttribute('role')) el.setAttribute('role', el.hasAttribute('data-message') ? 'link' : 'button')
        }
      },
    })
    .on('svg style', { element: (el) => void el.remove() })
    .on('style', {
      async text(chunk) {
        css += chunk.text
        if (!chunk.lastInTextNode) return void chunk.remove()
        const whole = css
        css = ''
        chunk.replace(await cleanCss(whole, options), { html: true })
      },
    })
    .onDocument({ comments: (c) => void c.remove() })
    .transform(new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))
    .text()
  return out.replace(/<!doctype[^>]*>/gi, '').trim()
}

/** The messages a cleaned view links to. */
export const messagesIn = (html: string) => [...html.matchAll(/\sdata-message="([^"]{1,600})"/g)].map((m) => decodeEntities(m[1])).slice(0, 500)
