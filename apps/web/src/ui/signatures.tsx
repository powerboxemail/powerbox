import { useRouter } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import { PenLine } from 'lucide-react'
import { useState } from 'react'
import type { Session } from '../model'
import { api } from '../mail-api'
import { loadSession } from './data'
import { RichEditor } from './editor'
import { toast } from './toast'

/** One HTML signature per address, added to new drafts and replies. */
export function Signatures({ session }: { session: Session }) {
  const router = useRouter()
  const [address, setAddress] = useState(session.identities[0]?.address ?? '')
  const current = session.identities.find((i) => i.address === address)
  const [html, setHtml] = useState(current?.signature ?? '')
  const [busy, setBusy] = useState(false)
  if (!session.identities.length) return null
  return (
    <section className="card">
      <h2>
        <PenLine size={18} /> Signatures
      </h2>
      <p className="hint">
        Added below new messages and above the quoted text in replies. Changing
        the From address swaps it.
      </p>
      <label className="composeLine plain">
        <span>Address</span>
        <select
          value={address}
          onChange={(e) => {
            setAddress(e.target.value)
            setHtml(
              session.identities.find((i) => i.address === e.target.value)
                ?.signature ?? '',
            )
          }}
        >
          {session.identities.map((i) => (
            <option key={i.address} value={i.address}>
              {i.address}
            </option>
          ))}
        </select>
      </label>
      <RichEditor
        key={address}
        compact
        label={'Signature for ' + address}
        initial={current?.signature ?? ''}
        placeholder="Name, title, phone…"
        onChange={setHtml}
      />
      <div className="cardActions">
        <Button
          disabled={busy || html === (current?.signature ?? '')}
          onClick={async () => {
            setBusy(true)
            try {
              await api('address/update', { address, signature: html })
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
      </div>
    </section>
  )
}
