import { useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { Field, FieldLabel } from '@ui-sdk/react/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select'
import { Check, ChevronDown, PenLine } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Session } from '../model'
import { api } from '../mail-api'
import { loadSession } from './data'
import { RichEditor } from './editor'
import { signatureImage } from './editor-dom'
import { toast } from './toast'

/**
 * Signatures changed but not saved, by address. Kept here so choosing another
 * address, or another page, and coming back doesn't lose them.
 */
const edits = new Map<string, string>()

/** One HTML signature per address, added to new drafts and replies. */
export function Signatures({ session }: { session: Session }) {
  const router = useRouter()
  const [address, setAddress] = useState(session.identities[0]?.address ?? '')
  const current = session.identities.find((i) => i.address === address)
  const saved = current?.signature ?? ''
  const [html, setHtml] = useState(() => edits.get(address) ?? saved)
  // Bumped to show the saved signature again after discarding changes.
  const [round, setRound] = useState(0)
  const change = (next: string) => {
    setHtml(next)
    if (next === saved) edits.delete(address)
    else edits.set(address, next)
  }
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (edits.size) e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])
  const [busy, setBusy] = useState(false)
  if (!session.identities.length) return null
  const items = session.identities.map((i) => ({
    value: i.address,
    label: i.address,
  }))
  return (
    <section className="card">
      <h2>
        <PenLine size={18} /> Signatures
      </h2>
      <p className="hint">
        Added below new messages and above the quoted text in replies. Changing
        the From address swaps it.
      </p>
      <Field className="settingRow">
        <FieldLabel>Address</FieldLabel>
        <Select
          value={address}
          onValueChange={(next) => {
            if (typeof next !== 'string') return
            setAddress(next)
            setHtml(
              edits.get(next) ??
                session.identities.find((i) => i.address === next)?.signature ??
                '',
            )
          }}
          items={items}
        >
          <SelectTrigger className="selectTrigger">
            <SelectValue />
            <ChevronDown size={16} aria-hidden="true" />
          </SelectTrigger>
          <SelectContent className="menu selectContent">
            {items.map((i) => (
              <SelectItem key={i.value} value={i.value}>
                <SelectItemIndicator>
                  <Check size={15} />
                </SelectItemIndicator>
                {i.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <RichEditor
        key={address + round}
        compact
        label={'Signature for ' + address}
        initial={html}
        placeholder="Name, title, phone…"
        onChange={change}
        onImage={async (file) => {
          try {
            return await signatureImage(file)
          } catch (e) {
            toast((e as Error).message, { type: 'error' })
            return null
          }
        }}
        onFiles={() =>
          toast(
            'A signature can have PNG, JPEG, GIF or WebP images, not files.',
          )
        }
      />
      <div className="cardActions">
        <Button
          disabled={busy || html === saved}
          onClick={async () => {
            setBusy(true)
            try {
              await api('address/update', { address, signature: html })
              edits.delete(address)
              await loadSession(true)
              await router.invalidate()
              toast('Signature saved', { type: 'success' })
            } catch (e) {
              toast((e as Error).message, { type: 'error' })
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? 'Saving…' : 'Save signature'}
        </Button>
        {html !== saved && (
          <Button
            className="ghost"
            disabled={busy}
            onClick={() => {
              edits.delete(address)
              setHtml(saved)
              setRound((n) => n + 1)
            }}
          >
            Discard changes
          </Button>
        )}
      </div>
    </section>
  )
}
