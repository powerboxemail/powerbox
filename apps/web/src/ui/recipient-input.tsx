import {
  Autocomplete,
  AutocompleteContent,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteLabel,
  AutocompleteList,
} from '@ui-sdk/react/autocomplete'
import { useRef, useState, type ReactNode, type Ref } from 'react'
import { SenderAvatar } from './sender-avatar'
import { choose, lastPart, matching, type Suggestion } from './suggest-input'

/** A whole address: offering similar ones would let Enter swap it for one. */
const COMPLETE = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/

/** Who to offer for the address being typed, the last in the field. */
export function recipientMatches(people: readonly Suggestion[], text: string) {
  const typed = lastPart(text).typed.toLowerCase()
  if (!typed || COMPLETE.test(typed)) return []
  const found = matching(people, text, true)
  // Past the @ it's an address: "ann@" isn't looking for joann@.
  return /^[^\s@]+@/.test(typed)
    ? found.filter((p) => p.value.toLowerCase().startsWith(typed))
    : found
}

/** To, Cc or Bcc in a draft: addresses separated by commas, suggested from past mail. */
export function RecipientInput({
  label,
  value,
  onValueChange,
  people,
  placeholder,
  inputRef,
  children,
}: {
  label: string
  value: string
  onValueChange: (value: string) => void
  people: readonly Suggestion[]
  placeholder?: string
  inputRef?: Ref<HTMLInputElement>
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const highlighted = useRef<string | null>(null)
  const items = recipientMatches(people, value)
  const shown = open && items.length > 0
  return (
    <Autocomplete
      value={value}
      onValueChange={(next, details) =>
        onValueChange(
          details.reason === 'item-press' && details.item
            ? choose(value, details.item.value, true)
            : next,
        )
      }
      open={shown}
      onOpenChange={setOpen}
      onHighlight={(item) => {
        highlighted.current = item
      }}
      // Enter here finishes an address. It must never send the message.
      onSubmit={(_, details) => details.event?.preventDefault()}
      filter={false}
      autoHighlight
    >
      <div className="composeLine">
        <AutocompleteLabel>{label}</AutocompleteLabel>
        <AutocompleteInput
          ref={inputRef}
          placeholder={placeholder}
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          // Captured, so it's caught before the draft's own Escape closes it.
          onKeyDownCapture={(e) => {
            if (e.key !== 'Escape' || !shown) return
            e.preventDefault()
            e.stopPropagation()
            setOpen(false)
          }}
          onKeyDown={(e) => {
            const pick = highlighted.current
            if (e.key !== 'Tab' || e.shiftKey || !shown || !pick) return
            if (!items.some((i) => i.value === pick)) return
            e.preventDefault()
            onValueChange(choose(value, pick, true))
            setOpen(false)
          }}
          onBlur={() => {
            const tidy = value.replace(/[\s,]+$/, '')
            if (tidy !== value) onValueChange(tidy)
          }}
        />
        {children}
      </div>
      <AutocompleteContent
        className="menu selectContent recipientMenu"
        align="start"
        sideOffset={4}
      >
        <AutocompleteList>
          {items.map((p) => (
            <AutocompleteItem key={p.value} value={p.value}>
              <SenderAvatar name={p.note || p.value} email={p.value} />
              <span className="recipientName">
                <b>{p.note || p.value}</b>
                {p.note && <small>{p.value}</small>}
              </span>
            </AutocompleteItem>
          ))}
        </AutocompleteList>
      </AutocompleteContent>
    </Autocomplete>
  )
}
