/**
 * The part of a draft its writer typed, as HTML: everything above the
 * signature and whatever it quotes or forwards.
 */
export function ownPart(html: string) {
  const end = html.search(
    /<[a-z]+\s[^>]*?(?:data-signature|class="[^"]*\bgmail_quote\b)/i,
  )
  return end < 0 ? html : html.slice(0, end)
}
