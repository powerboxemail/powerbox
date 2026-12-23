import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover'
import { ToolbarButton } from '@ui-sdk/react/toolbar'
import { Smile, Table2, Trash2 } from 'lucide-react'
import { useEffect, useState, type RefObject } from 'react'
import type { EMOJI } from './emoji'

const keepFocus = (e: React.MouseEvent) => e.preventDefault()
/** Enter and submit here stay out of the compose form around the editor. */
const contain = (action: () => void) => (e: React.FormEvent) => {
  e.preventDefault()
  e.stopPropagation()
  action()
}

/** Popovers render outside the compose form, once there is a page. */
function useBody() {
  const [body, setBody] = useState<HTMLElement | null>(null)
  useEffect(() => setBody(document.body), [])
  return body
}

export function EmojiPicker({
  editor,
  onPick,
}: {
  editor: RefObject<HTMLElement | null>
  onPick: (emoji: string) => void
}) {
  const body = useBody()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [all, setAll] = useState<typeof EMOJI>([])
  useEffect(() => {
    if (!open) return setQuery('')
    if (!all.length)
      void import('./emoji').then(
        (m) => setAll(m.EMOJI),
        () => {},
      )
  }, [open])
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const groups = all
    .map((g) => ({
      ...g,
      items: g.items.filter(([, name]) => words.every((w) => name.includes(w))),
    }))
    .filter((g) => g.items.length)
  const pick = (emoji: string) => {
    setOpen(false)
    onPick(emoji)
  }
  const first = groups[0]?.items[0]?.[0]
  return (
    <Popover open={open} onOpenChange={setOpen} container={body ?? undefined}>
      <ToolbarButton
        render={<PopoverTrigger />}
        className="tool"
        title="Emoji"
        aria-label="Emoji"
        onMouseDown={keepFocus}
      >
        <Smile size={17} />
      </ToolbarButton>
      <PopoverContent
        className="menu emojiPicker"
        collisionPadding={12}
        finalFocus={() => editor.current}
      >
        <PopoverTitle className="visuallyHidden">Insert emoji</PopoverTitle>
        <form onSubmit={contain(() => words.length && first && pick(first))}>
          <Input
            value={query}
            onValueChange={setQuery}
            placeholder="Search emoji"
            aria-label="Search emoji"
            autoComplete="off"
          />
        </form>
        <div className="emojiList">
          {groups.map((g) => (
            <div key={g.group} role="group" aria-label={g.group}>
              <p aria-hidden="true">{g.group}</p>
              <div className="emojiGrid">
                {g.items.map(([emoji, name]) => (
                  <button
                    key={emoji}
                    type="button"
                    title={name}
                    aria-label={name}
                    onClick={() => pick(emoji)}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {!!all.length && !groups.length && (
            <p role="status">No emoji match “{query.trim()}”.</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function TablePicker({
  editor,
  onInsert,
  anchor,
  ...control
}: {
  editor: RefObject<HTMLElement | null>
  onInsert: (rows: number, columns: number, header: boolean) => void
  /** Opened from elsewhere, beside this, instead of by a button of its own. */
  anchor?: RefObject<HTMLElement | null>
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const body = useBody()
  const [own, setOwn] = useState(false)
  const open = control.open ?? own
  const setOpen = control.onOpenChange ?? setOwn
  const [rows, setRows] = useState('3')
  const [columns, setColumns] = useState('3')
  const [header, setHeader] = useState(true)
  const within = (value: string, max: number) =>
    /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= max
  const ok = within(rows, 50) && within(columns, 12)
  return (
    <Popover open={open} onOpenChange={setOpen} container={body ?? undefined}>
      {!anchor && (
        <ToolbarButton
          render={<PopoverTrigger />}
          className="tool"
          title="Insert table"
          aria-label="Insert table"
          onMouseDown={keepFocus}
        >
          <Table2 size={17} />
        </ToolbarButton>
      )}
      <PopoverContent
        className="menu tablePicker"
        anchor={anchor?.current ?? undefined}
        collisionPadding={12}
        finalFocus={() => editor.current}
      >
        <form
          className="linkForm"
          noValidate
          onSubmit={contain(() => {
            if (!ok) return
            setOpen(false)
            onInsert(Number(rows), Number(columns), header)
          })}
        >
          <PopoverTitle className="visuallyHidden">Insert table</PopoverTitle>
          <label className="linkField">
            <span>Rows</span>
            <Input
              type="number"
              min={1}
              max={50}
              value={rows}
              onValueChange={setRows}
            />
          </label>
          <label className="linkField">
            <span>Columns</span>
            <Input
              type="number"
              min={1}
              max={12}
              value={columns}
              onValueChange={setColumns}
            />
          </label>
          <label className="tableHeader">
            <input
              type="checkbox"
              checked={header}
              onChange={(e) => setHeader(e.target.checked)}
            />
            First row is a heading
          </label>
          {!ok && (
            <p className="linkError" role="alert">
              Up to 50 rows and 12 columns.
            </p>
          )}
          <div className="linkActions">
            <span className="grow" />
            <Button type="submit" className="primary small" disabled={!ok}>
              Insert
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

const WIDTHS = [
  ['Small', 160],
  ['Medium', 360],
  ['Original', 0],
] as const

/** Size, description and removal for the image that was clicked. */
export function ImagePopover({
  image,
  editor,
  onClose,
  onChange,
}: {
  image: HTMLImageElement | null
  editor: RefObject<HTMLElement | null>
  onClose: () => void
  onChange: () => void
}) {
  const body = useBody()
  const [alt, setAlt] = useState('')
  const [width, setWidth] = useState(0)
  useEffect(() => {
    setAlt(image?.alt ?? '')
    setWidth(Number(image?.getAttribute('width')) || 0)
  }, [image])
  if (!body) return null
  return (
    <Popover
      open={!!image}
      onOpenChange={(open) => !open && onClose()}
      container={body}
    >
      <PopoverContent
        className="menu imagePopover"
        anchor={image}
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        initialFocus="none"
        finalFocus={() => editor.current}
      >
        <PopoverTitle className="visuallyHidden">Image</PopoverTitle>
        <div className="imageSizes" role="group" aria-label="Size">
          {WIDTHS.map(([name, value]) => (
            <Button
              key={name}
              className="ghost small"
              aria-pressed={width === value}
              onClick={() => {
                if (!image) return
                // The attribute too: Outlook ignores the style.
                if (value) image.setAttribute('width', String(value))
                else image.removeAttribute('width')
                image.removeAttribute('height')
                image.style.width = value ? value + 'px' : ''
                image.style.maxWidth = '100%'
                image.style.height = value ? 'auto' : ''
                setWidth(value)
                onChange()
              }}
            >
              {name}
            </Button>
          ))}
          <Button
            className="ghost icon small danger"
            aria-label="Remove image"
            title="Remove image"
            onClick={() => {
              image?.remove()
              onClose()
              onChange()
            }}
          >
            <Trash2 size={15} />
          </Button>
        </div>
        <form className="linkForm" onSubmit={contain(onClose)}>
          <label className="linkField">
            <span>Description</span>
            <Input
              value={alt}
              maxLength={300}
              placeholder="For people who can’t see it"
              onValueChange={(value) => {
                setAlt(value)
                if (!image) return
                image.alt = value
                onChange()
              }}
            />
          </label>
        </form>
      </PopoverContent>
    </Popover>
  )
}
