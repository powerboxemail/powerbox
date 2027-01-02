import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog'
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field'
import { Input } from '@ui-sdk/react/input'
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuTrigger,
} from '@ui-sdk/react/menu'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { Check, ChevronDown, LayoutGrid, Search, SlidersHorizontal, X } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import type { AppWidget } from '../apps-model'
import { AppIcon } from './app-icon'
import { widgetKey } from './app-widgets'

export function HomeLayoutMenu({
  editing,
  canCustomize,
  canArrange,
  onCustomize,
  onArrange,
}: {
  editing: boolean
  canCustomize: boolean
  canArrange: boolean
  onCustomize: () => void
  onArrange: (next: boolean) => void
}) {
  if (editing) {
    return (
      <Button
        className="primary small"
        aria-label="Finish arranging widgets"
        onClick={() => onArrange(false)}
      >
        <Check size={14} aria-hidden="true" />
        <span>Done</span>
      </Button>
    )
  }
  if (!canCustomize && !canArrange) return null
  return (
    <Menu
      onAction={(value) => {
        if (value === 'customize') onCustomize()
        if (value === 'arrange') onArrange(true)
      }}
    >
      <MenuTrigger className="button small" aria-label="Home layout">
        <SlidersHorizontal size={14} aria-hidden="true" />
        <span>Layout</span>
        <ChevronDown size={13} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent className="menu" align="end" sideOffset={6}>
        {canCustomize && (
          <MenuItem value="customize">
            <MenuItemIcon>
              <SlidersHorizontal size={14} />
            </MenuItemIcon>
            Customize widgets
          </MenuItem>
        )}
        {canArrange && (
          <MenuItem value="arrange">
            <MenuItemIcon>
              <LayoutGrid size={14} />
            </MenuItemIcon>
            Arrange layout
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  )
}

export function HomeCustomizeDialog({
  open,
  onOpenChange,
  widgets,
  activeKeys,
  onToggle,
  footerLink,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  widgets: AppWidget[]
  activeKeys: ReadonlySet<string>
  onToggle: (app: string, widget: string, on: boolean) => Promise<unknown> | void
  footerLink?: ReactNode
}) {
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return widgets
    return widgets.filter(
      (w) =>
        w.title.toLowerCase().includes(q) || w.name.toLowerCase().includes(q),
    )
  }, [widgets, query])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) setQuery('')
      }}
    >
      <DialogBackdrop className="backdrop" />
      <DialogContent className="dialog homeCustomizeDialog">
        <div className="homeDialogHead">
          <div>
            <DialogTitle>Customize Home</DialogTitle>
            <DialogDescription>
              Choose which app widgets appear on your Home dashboard.
            </DialogDescription>
          </div>
          <DialogClose className="ghost icon small" aria-label="Close">
            <X size={16} />
          </DialogClose>
        </div>
        {widgets.length > 4 && (
          <div className="appsSearchWrap homeDialogSearch">
            <Search size={15} className="appsSearchIcon" aria-hidden="true" />
            <Input
              value={query}
              onValueChange={setQuery}
              placeholder="Filter widgets…"
              aria-label="Filter widgets"
              className="appsSearchInput"
            />
            {query && (
              <Button
                className="ghost icon small appsSearchClear"
                aria-label="Clear widget filter"
                onClick={() => setQuery('')}
              >
                <X size={14} />
              </Button>
            )}
          </div>
        )}
        {filtered.length ? (
          <ul className="customizeTray">
            {filtered.map((w) => {
              const key = widgetKey(w.app, w.id)
              return (
                <CustomizeRow
                  key={key}
                  widget={w}
                  active={activeKeys.has(key)}
                  onToggle={(on) => onToggle(w.app, w.id, on)}
                />
              )
            })}
          </ul>
        ) : (
          <p className="hint">
            {widgets.length
              ? 'No widgets match your search.'
              : 'None of your installed apps offer Home widgets yet.'}
          </p>
        )}
        <div className="dialogActions homeDialogFoot">
          {footerLink ?? <span />}
          <DialogClose className="primary">Done</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function CustomizeRow({
  widget: w,
  active,
  onToggle,
}: {
  widget: AppWidget
  active: boolean
  onToggle: (on: boolean) => Promise<unknown> | void
}) {
  const [busy, setBusy] = useState(false)
  return (
    <li>
      <Field className="customizeRow">
        <div className="customizeRowInfo">
          <AppIcon app={{ id: w.app, icon: w.icon, gate: w.gate }} size="small" />
          <div className="customizeRowText">
            <FieldLabel>{w.title}</FieldLabel>
            <FieldDescription>
              {w.name} · {w.size === 'wide' ? 'Wide' : 'Compact'}
            </FieldDescription>
          </div>
        </div>
        <Switch
          checked={active}
          disabled={busy}
          onCheckedChange={(on) => {
            setBusy(true)
            Promise.resolve(onToggle(on)).finally(() => setBusy(false))
          }}
        >
          <SwitchThumb />
        </Switch>
      </Field>
    </li>
  )
}
