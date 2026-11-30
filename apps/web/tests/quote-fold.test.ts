import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { textToHtml } from '../src/server/html'

const { window } = new JSDOM('<!doctype html><body></body>')
Object.defineProperty(globalThis, 'DOMParser', {
  value: window.DOMParser,
  configurable: true,
})

/** What the reader would show folded, and what stays in view. */
async function fold(html: string, subject = 'Re: Plans') {
  const { foldQuote } = await import('../src/ui/quote-fold')
  const out = foldQuote(html, subject)
  if (out === null) return null
  const body = new window.DOMParser().parseFromString(
    '<body>' + out,
    'text/html',
  ).body
  const hidden = [...body.querySelectorAll('[data-pb-folded]')]
  const bar = body.querySelector('[data-pb-fold-bar]')!
  assert.ok(bar, 'a toggle is added')
  assert.equal(bar.querySelector('summary')!.textContent, '•••')
  assert.equal(
    bar.nextElementSibling,
    hidden[0],
    'the toggle sits where the quote starts',
  )
  for (const el of [...hidden, ...body.querySelectorAll('style')]) el.remove()
  bar.remove()
  return {
    shown: body.textContent!.replace(/\s+/g, ' ').trim(),
    hidden: hidden.length,
    html: out,
  }
}

test('Powerbox and Gmail replies fold their quoted history', async () => {
  const powerbox =
    '<div>received!</div><div><br></div><div class="gmail_quote"><div class="gmail_attr">On Sun, Nov 29, 2026 at 8:39 PM, A wrote:<br></div>' +
    '<blockquote class="gmail_quote"><div>ok go</div></blockquote></div>'
  assert.deepEqual(
    { ...(await fold(powerbox))!, html: undefined },
    {
      shown: 'received!',
      hidden: 1,
      html: undefined,
    },
  )
  const gmail =
    '<style>.x{color:red}</style><div dir="auto">Thanks a lot.</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Sun, Nov 29, 2026, 20:47 FJB Test wrote:<br></div>' +
    '<blockquote class="gmail_quote"><div>received!</div><blockquote>ok go</blockquote></blockquote></div>'
  const folded = (await fold(gmail))!
  assert.equal(folded.shown, 'Thanks a lot.')
  assert.ok(folded.html.startsWith('<style>'), 'the mail keeps its styles')
})

test('Apple Mail, Thunderbird and Outlook replies fold too', async () => {
  const apple =
    '<div>Sounds good</div><div><br><blockquote type="cite">On Nov 29, 2026, at 8:47 PM, X &lt;x@y.z&gt; wrote:<br><br></blockquote></div>' +
    '<blockquote type="cite"><div>Shall we meet?</div></blockquote>'
  assert.equal((await fold(apple))!.shown, 'Sounds good')

  const thunderbird =
    '<p>Thanks</p><div class="moz-cite-prefix">On 11/29/26 8:47 PM, X wrote:<br></div><blockquote type="cite">original</blockquote>'
  const tb = (await fold(thunderbird))!
  assert.equal(tb.shown, 'Thanks')
  assert.equal(tb.hidden, 2, 'the attribution line folds with the quote')

  const outlookWeb =
    '<div>Reply text</div><div id="appendonsend"></div><hr style="display:inline-block;width:98%">' +
    '<div id="divRplyFwdMsg" dir="ltr"><b>From:</b> X<br><b>Sent:</b> Sunday<br><b>Subject:</b> Plans</div><div>Original text</div>'
  assert.equal((await fold(outlookWeb))!.shown, 'Reply text')

  const outlookDesktop =
    '<div class="WordSection1"><p>Reply here</p><p>&nbsp;</p><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0in 0in 0in">' +
    '<p><b>From:</b> X <br><b>Sent:</b> Sunday<br><b>Subject:</b> Plans</p></div><p>&nbsp;</p><p>Original</p></div>'
  assert.equal((await fold(outlookDesktop))!.shown, 'Reply here')
})

test('forwards, inline answers and quote-only messages stay in view', async () => {
  const gmailForward =
    '<div>FYI</div><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: X</div><div>body</div></div>'
  assert.equal(await fold(gmailForward), null)
  const reply =
    '<div>hi</div><div class="gmail_quote"><blockquote>old</blockquote></div>'
  assert.equal(await fold(reply, 'Fwd: Plans'), null)
  assert.equal(await fold(reply, 'FW: Plans'), null)
  const outlookForward =
    '<div>FYI</div><hr><div id="divRplyFwdMsg">________________________________<br>-----Original Message-----<br>From: X</div><div>body</div>'
  assert.equal(await fold(outlookForward), null)
  const inline =
    '<div>Answers below</div><blockquote>Question one?</blockquote><div>Yes.</div><blockquote>Question two?</blockquote><div>No.</div>'
  assert.equal(await fold(inline), null)
  assert.equal(await fold('<blockquote>Only a quote</blockquote>'), null)
  assert.equal(await fold('<div>No quote at all</div>'), null)
  // A quotation inside the message, with more text after it, is content.
  assert.equal(
    await fold(
      '<p>As they say:</p><blockquote>Less is more.</blockquote><p>Agreed?</p>',
    ),
    null,
  )
})

test('plain-text replies split their trailing quote for folding', async () => {
  const text =
    'Sounds good.\n\nOn Sun, Nov 29, 2026 at 8:39 PM, Abu <\nabu@x.com> wrote:\n> ok go\n>\n> see https://x.com/a\n'
  const html = textToHtml(text, { quotes: true })
  assert.match(
    html,
    /^<div style="[^"]+">Sounds good\.<\/div><div class="pb_text_quote" style="[^"]+">On Sun, Nov 29, 2026 at 8:39 PM, Abu &lt;\nabu@x\.com&gt; wrote:\n&gt; ok go/,
  )
  assert.ok(html.includes('<a href="https://x.com/a">'))
  assert.equal((await fold(html))!.shown, 'Sounds good.')
  // Without the option, or when there's nothing but a quote, it stays whole.
  assert.equal(textToHtml(text).match(/<div/g)!.length, 1)
  assert.equal(
    textToHtml('> only quoted\n> text', { quotes: true }).match(/<div/g)!
      .length,
    1,
  )
  // Quoted lines followed by an answer aren't a trailing quote.
  assert.equal(
    textToHtml('> question\nanswer', { quotes: true }).match(/<div/g)!.length,
    1,
  )
})
