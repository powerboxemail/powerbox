import { Button } from '@ui-sdk/react/button'
import { Bell, BellOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import { toast } from './toast'

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const output = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i)
  return output
}

export function PushSettings() {
  const [supported, setSupported] = useState(false)
  const [publicKey, setPublicKey] = useState<string | null>(null)
  const [subscribed, setSubscribed] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const canPush =
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    setSupported(canPush)
    if (!canPush) return
    api<{ enabled: boolean; publicKey: string | null }>('push/config')
      .then((c) => setPublicKey(c.enabled ? c.publicKey : null))
      .catch(() => setPublicKey(null))
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => setSubscribed(!!sub))
      .catch(() => {})
  }, [])

  if (!supported || !publicKey) return null

  const enable = async () => {
    setBusy(true)
    try {
      const perm = await Notification.requestPermission()
      if (perm !== 'granted') {
        toast('Notification permission was denied.', { type: 'error' })
        return
      }
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      })
      const json = sub.toJSON()
      await api('v1/push/register', {
        platform: 'web',
        endpoint: sub.endpoint,
        keys: json.keys ?? {},
      })
      setSubscribed(true)
      toast('Push notifications enabled on this device.')
    } catch (error) {
      toast((error as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const disable = async () => {
    setBusy(true)
    try {
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.getSubscription()
      if (sub) {
        const list = await api<{ items: { id: string; endpoint: string }[] }>('v1/push')
        const match = list.items.find((i) => i.endpoint === sub.endpoint)
        if (match) {
          await fetch(`/api/v1/push/${match.id}`, { method: 'DELETE' })
        }
        await sub.unsubscribe()
      }
      setSubscribed(false)
      toast('Push notifications turned off on this device.')
    } catch (error) {
      toast((error as Error).message, { type: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card" id="push">
      <h2>
        <Bell size={18} /> Push notifications
      </h2>
      <p className="hint">
        Get notified on this device when new mail arrives in your inbox.
      </p>
      <div className="settingRow">
        {subscribed ? (
          <Button className="ghost" disabled={busy} onClick={() => void disable()}>
            <BellOff size={16} /> Turn off notifications
          </Button>
        ) : (
          <Button disabled={busy} onClick={() => void enable()}>
            <Bell size={16} /> Enable notifications
          </Button>
        )}
      </div>
    </section>
  )
}
