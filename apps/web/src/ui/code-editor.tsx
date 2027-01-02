import { Field, FieldLabel } from '@ui-sdk/react/field'
import { Textarea } from '@ui-sdk/react/textarea'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'

export type CursorState = {
  line: number
  col: number
  lines: number
  chars: number
  selection: number
}

type TokenKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'keyword'
  | 'literal'
  | 'sdk'
  | 'fn'
  | 'prop'
  | 'punct'

type Token = { kind: TokenKind; text: string; pos: number }

const JS_KEYWORDS = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'extends',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'of',
  'return',
  'switch',
  'throw',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'yield',
])

const JS_LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'])

const SDK_NAMES = new Set([
  'pb',
  'manifest',
  'onMail',
  'onPanel',
  'onHome',
  'onWidget',
  'onCommand',
  'onSchedule',
  'onBeforeSend',
  'onSent',
  'onReview',
])

const JS_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|(?<=[(=,!:?[&|]\s*)\/(?:\\.|[^/\\\n])+\/[dgimsuvy]*|\b\d+(?:_\d+)*(?:\.\d+)?(?:e[+-]?\d+)?\b|\b[A-Za-z_$][\w$]*\b|[{}()[\].,:;?+\-*/%=!<>&|^~]+)/g

const JSON_RE =
  /("(?:\\.|[^"\\\n])*"(?=\s*:)|"(?:\\.|[^"\\\n])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:])/g

function tokenize(code: string, language: 'js' | 'json'): Token[] {
  if (!code) return []
  const re = language === 'json' ? JSON_RE : JS_RE
  re.lastIndex = 0
  const out: Token[] = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(code))) {
    if (m.index > last) out.push({ kind: 'plain', text: code.slice(last, m.index), pos: last })
    const text = m[0]
    let kind: TokenKind = 'plain'
    if (language === 'json') {
      if (text.startsWith('"')) {
        const after = code.slice(m.index + text.length)
        kind = /^\s*:/.test(after) ? 'prop' : 'string'
      } else if (/^[-0-9]|^(true|false|null)$/.test(text)) {
        kind = 'literal'
      } else {
        kind = 'punct'
      }
    } else if (text.startsWith('//') || text.startsWith('/*')) {
      kind = 'comment'
    } else if (text.startsWith("'") || text.startsWith('"') || text.startsWith('`')) {
      kind = 'string'
    } else if (text.startsWith('/') && text.length > 1) {
      kind = 'literal'
    } else if (/^\d/.test(text)) {
      kind = 'literal'
    } else if (JS_KEYWORDS.has(text)) {
      kind = 'keyword'
    } else if (JS_LITERALS.has(text)) {
      kind = 'literal'
    } else if (SDK_NAMES.has(text)) {
      kind = 'sdk'
    } else if (/^[A-Za-z_$]/.test(text)) {
      const next = code[m.index + text.length]
      if (next === '(') kind = 'fn'
      else if (next === ':' && code[m.index + text.length + 1] !== ':') kind = 'prop'
    } else {
      kind = 'punct'
    }
    out.push({ kind, text, pos: m.index })
    last = m.index + text.length
  }
  if (last < code.length) out.push({ kind: 'plain', text: code.slice(last), pos: last })
  return out
}

function cursorFrom(value: string, start: number, end: number): CursorState {
  const before = value.slice(0, start)
  const line = before.split('\n').length
  const nl = before.lastIndexOf('\n')
  return {
    line,
    col: start - nl,
    lines: value ? value.split('\n').length : 1,
    chars: value.length,
    selection: Math.abs(end - start),
  }
}

export function CodeEditor({
  value,
  onChange,
  language = 'js',
  label = 'app.js',
  readOnly = false,
  streaming = false,
  placeholder,
  textareaRef,
  onSave,
  onCursorChange,
}: {
  value: string
  onChange?: (next: string) => void
  language?: 'js' | 'json'
  label?: string
  readOnly?: boolean
  streaming?: boolean
  placeholder?: string
  textareaRef?: RefObject<HTMLTextAreaElement | null>
  onSave?: () => void
  onCursorChange?: (cursor: CursorState) => void
}) {
  const localRef = useRef<HTMLTextAreaElement>(null)
  const inputRef = textareaRef ?? localRef
  const preRef = useRef<HTMLPreElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const [activeLine, setActiveLine] = useState(1)
  const [scrollTop, setScrollTop] = useState(0)

  const lineCount = useMemo(() => Math.max(1, value.split('\n').length), [value])
  const tokens = useMemo(() => tokenize(value, language), [value, language])

  const syncScroll = () => {
    const el = inputRef.current
    if (!el) return
    if (preRef.current) {
      preRef.current.scrollTop = el.scrollTop
      preRef.current.scrollLeft = el.scrollLeft
    }
    if (gutterRef.current) gutterRef.current.scrollTop = el.scrollTop
    setScrollTop(el.scrollTop)
  }

  const reportCursor = () => {
    const el = inputRef.current
    if (!el) return
    const next = cursorFrom(value, el.selectionStart ?? 0, el.selectionEnd ?? 0)
    setActiveLine(next.line)
    onCursorChange?.(next)
  }

  useEffect(() => {
    if (!streaming) return
    const el = inputRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    syncScroll()
  }, [value, streaming])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    onCursorChange?.(cursorFrom(value, el.selectionStart ?? 0, el.selectionEnd ?? 0))
    const onSelect = () => reportCursor()
    el.addEventListener('select', onSelect)
    return () => el.removeEventListener('select', onSelect)
  }, [value])

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      onSave?.()
      return
    }
    if (readOnly || !onChange) return
    const el = e.currentTarget
    const start = el.selectionStart
    const end = el.selectionEnd

    if (e.key === 'Tab') {
      e.preventDefault()
      if (start === end && !e.shiftKey) {
        const next = value.slice(0, start) + '  ' + value.slice(end)
        onChange(next)
        requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = start + 2
          reportCursor()
        })
        return
      }
      const lineStart = value.lastIndexOf('\n', start - 1) + 1
      const block = value.slice(lineStart, end)
      const lines = block.split('\n')
      let deltaFirst = 0
      let deltaTotal = 0
      const updated = lines
        .map((line, i) => {
          if (e.shiftKey) {
            const cut = line.startsWith('  ') ? 2 : line.startsWith('\t') || line.startsWith(' ') ? 1 : 0
            if (i === 0) deltaFirst = -cut
            deltaTotal -= cut
            return line.slice(cut)
          }
          if (i === 0) deltaFirst = 2
          deltaTotal += 2
          return '  ' + line
        })
        .join('\n')
      onChange(value.slice(0, lineStart) + updated + value.slice(end))
      requestAnimationFrame(() => {
        el.selectionStart = Math.max(lineStart, start + deltaFirst)
        el.selectionEnd = Math.max(lineStart, end + deltaTotal)
        reportCursor()
      })
      return
    }

    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1
      const before = value.slice(lineStart, start)
      const indent = before.match(/^[ \t]*/)?.[0] ?? ''
      const extra = /[{[(]\s*$/.test(before) ? '  ' : ''
      if (indent || extra) {
        e.preventDefault()
        const insert = '\n' + indent + extra
        onChange(value.slice(0, start) + insert + value.slice(end))
        requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = start + insert.length
          reportCursor()
        })
      }
    }
  }

  return (
    <div className="ideCode" data-readonly={readOnly || undefined} data-streaming={streaming || undefined}>
      <div ref={gutterRef} className="ideGutter" aria-hidden="true">
        {Array.from({ length: lineCount }, (_, i) => (
          <span key={i + 1} data-active={activeLine === i + 1 || undefined}>
            {i + 1}
          </span>
        ))}
      </div>
      <div className="ideSurface">
        {!readOnly && (
          <div
            className="ideActiveLine"
            aria-hidden="true"
            style={{ transform: `translateY(${12 + (activeLine - 1) * 21 - scrollTop}px)` }}
          />
        )}
        <pre ref={preRef} className="ideHighlight" aria-hidden="true">
          {tokens.map((t) =>
            t.kind === 'plain' ? (
              t.text
            ) : (
              <span key={t.pos} className={`tok-${t.kind}`}>
                {t.text}
              </span>
            ),
          )}
          {'\n'}
        </pre>
        <Field className="ideTextareaField">
          <FieldLabel className="visuallyHidden">{label}</FieldLabel>
          <Textarea
            ref={inputRef}
            className="ideTextarea"
            value={value}
            onValueChange={(next) => !readOnly && onChange?.(next)}
            readOnly={readOnly}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            placeholder={placeholder}
            onScroll={syncScroll}
            onKeyDown={handleKeyDown}
            onKeyUp={reportCursor}
            onClick={reportCursor}
          />
        </Field>
      </div>
    </div>
  )
}
