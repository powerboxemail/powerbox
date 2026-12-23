import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteLabel,
  AutocompleteList,
} from '@ui-sdk/react/autocomplete'
import {
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react'

export type Suggestion = {
  value: string
  /** What it is, beside it: a person's name, say. Typing finds it too. */
  note?: string
}

/** Enough to scan; typing narrows the rest. */
const SHOWN = 8

/** A comma-separated field: what's settled, and what's being typed. */
export function lastPart(text: string) {
  const cut = text.lastIndexOf(',') + 1
  return { before: text.slice(0, cut).trimEnd(), typed: text.slice(cut).trim() }
}

/** The suggestions to offer for `text`, best first. */
export function matching(
  suggestions: readonly Suggestion[],
  text: string,
  list = false,
) {
  const { before, typed } = list
    ? lastPart(text)
    : { before: '', typed: text.trim() }
  const taken = new Set(before.split(',').map((s) => s.trim().toLowerCase()))
  // A field that already holds a suggestion offers the others.
  const settled =
    !list &&
    suggestions.some((s) => s.value.toLowerCase() === typed.toLowerCase())
  const query = settled ? '' : typed.toLowerCase()
  const starts: Suggestion[] = []
  const named: Suggestion[] = []
  const contains: Suggestion[] = []
  for (const s of suggestions) {
    const value = s.value.toLowerCase()
    if (taken.has(value) || value === typed.toLowerCase()) continue
    const note = (s.note ?? '').toLowerCase()
    if (value.startsWith(query)) starts.push(s)
    else if ((' ' + note).includes(' ' + query)) named.push(s)
    else if ((value + ' ' + note).includes(query)) contains.push(s)
  }
  return [...starts, ...named, ...contains].slice(0, SHOWN)
}

/** `text` with `value` in place of what was being typed. */
export function choose(text: string, value: string, list = false) {
  if (!list) return value
  const { before } = lastPart(text)
  return (before ? before + ' ' : '') + value + ', '
}

/**
 * A labelled text field that suggests while you type. Anything typed is
 * fine. With `list` it holds several, separated by commas, and suggests for
 * the last one.
 */
export function SuggestInput({
  label,
  value,
  onValueChange,
  suggestions,
  list = false,
  description,
  ...input
}: {
  label: string
  value: string
  onValueChange: (value: string) => void
  suggestions: readonly Suggestion[]
  list?: boolean
  description?: ReactNode
} & Pick<InputHTMLAttributes<HTMLInputElement>, 'placeholder' | 'inputMode'>) {
  const [open, setOpen] = useState(false)
  const descriptionId = useId()
  const items = matching(suggestions, value, list)
  return (
    <Autocomplete
      value={value}
      onValueChange={(next, details) =>
        onValueChange(
          details.reason === 'item-press' && details.item
            ? choose(value, details.item.value, list)
            : next,
        )
      }
      open={open && items.length > 0}
      onOpenChange={(next, details) => {
        // Choosing one of several leaves the list up for the next.
        if (list && details.reason === 'item-press') return details.cancel()
        setOpen(next)
      }}
      filter={false}
      openOnFocus
      autoHighlight={list}
    >
      <div className="suggestField">
        <AutocompleteLabel>{label}</AutocompleteLabel>
        <AutocompleteInput
          {...input}
          // The comma ready for one more isn't needed after the last.
          onBlur={() => {
            const tidy = value.replace(/[\s,]+$/, '')
            if (list && tidy !== value) onValueChange(tidy)
          }}
          aria-describedby={description ? descriptionId : undefined}
          autoCapitalize="none"
          spellCheck={false}
        />
        {description && (
          <p id={descriptionId} className="fieldNote">
            {description}
          </p>
        )}
      </div>
      <AutocompleteContent className="menu selectContent" sideOffset={6}>
        <AutocompleteList>
          {items.map((s) => (
            <AutocompleteItem key={s.value} value={s.value}>
              <span>{s.value}</span>
              {s.note && <small>{s.note}</small>}
            </AutocompleteItem>
          ))}
        </AutocompleteList>
      </AutocompleteContent>
    </Autocomplete>
  )
}
