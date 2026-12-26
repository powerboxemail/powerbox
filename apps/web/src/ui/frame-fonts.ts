let faces: string | null = null

/**
 * The app's @font-face rules, for a page inside a frame: a frame starts
 * without them. Read from the loaded stylesheets, so the files are the ones
 * the browser already has. Empty when a stylesheet can't be read, and the
 * frame then falls back to the system font.
 */
export function frameFonts() {
  if (faces !== null) return faces
  const found: string[] = []
  const collect = (sheet: CSSStyleSheet) => {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      return
    }
    for (const rule of rules) {
      const type = rule.constructor.name
      if (type === 'CSSImportRule') {
        const nested = (rule as CSSImportRule).styleSheet
        if (nested) collect(nested)
      } else if (type === 'CSSFontFaceRule')
        // Addresses are relative to the stylesheet; the frame has no such base.
        found.push(
          rule.cssText.replace(
            /url\("([^"]+)"\)/g,
            (_, url: string) =>
              `url("${new URL(url, sheet.href ?? document.baseURI).href}")`,
          ),
        )
    }
  }
  for (const sheet of document.styleSheets) collect(sheet)
  // Not remembered while empty: the stylesheet may still be loading.
  if (found.length) faces = found.join('\n')
  return found.join('\n')
}
