import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Ban } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import { act } from './mail-actions'
import { ago } from './data'
import { toast } from './toast'

type Blocked = { pattern: string; created_at: number }

/** Senders and domains whose mail goes straight to Trash. */
export function BlockedSenders() {
  const [items, setItems] = useState<Blocked[] | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () =>
    api<{ items: Blocked[] }>('blocked').then(
      (r) => setItems(r.items),
      (e) => toast((e as Error).message, { type: 'error' }),
    )
  useEffect(() => {
    void load()
  }, [])
  const change = async (action: 'block' | 'unblock', pattern: string) => {
    setBusy(true)
    try {
      const result = await act({ action, pattern })
      await load()
      if (action === 'block') setValue('')
      toast(action === 'block' ? `Blocked ${pattern}` : `Unblocked ${pattern}`, {
        action: result.undo.length
          ? {
              label: 'Undo',
              onAction: async () => {
                for (const step of result.undo) await act(step).catch(() => {})
                await load()
              },
            }
          : undefined,
      })
    } catch (e) {
      toast((e as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card" id="blocked">
      <h2>
        <Ban size={18} /> Blocked senders
      </h2>
      <p className="hint">
        Mail from these addresses and domains goes straight to Trash, read, and
        no app sees it. Senders aren’t told. Block someone from a message’s ⋯
        menu, or add them here.
      </p>
      {items && items.length > 0 && (
        <ul className="addressRows">
          {items.map((b) => (
            <li key={b.pattern} className="addressRow">
              <span className="addressMain">
                <b>{b.pattern.startsWith('@') ? 'Everyone at ' + b.pattern.slice(1) : b.pattern}</b>
                <small className="hint">Blocked {ago(b.created_at)}</small>
              </span>
              <Button
                className="ghost small"
                disabled={busy}
                onClick={() => void change('unblock', b.pattern)}
              >
                Unblock
              </Button>
            </li>
          ))}
        </ul>
      )}
      {items && !items.length && <p className="hint">You haven’t blocked anyone.</p>}
      <form
        className="inlineForm"
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) void change('block', value.trim())
        }}
      >
        <Input
          value={value}
          onValueChange={setValue}
          placeholder="name@example.com or @example.com"
          aria-label="Address or domain to block"
          spellCheck={false}
          autoComplete="off"
        />
        <Button type="submit" disabled={busy || !value.trim()}>
          Block
        </Button>
      </form>
    </section>
  )
}
