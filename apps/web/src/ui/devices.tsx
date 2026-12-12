import { Button } from '@ui-sdk/react/button'
import { Laptop } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import { ago } from './data'
import { toast } from './toast'

type Device = {
  id: string
  name: string
  clientId: string
  scope: string
  createdAt: number
  lastUsedAt: number | null
  expiresAt: number
}

export function ConnectedDevices() {
  const [devices, setDevices] = useState<Device[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = () =>
    api<{ items: Device[] }>('v1/devices').then(
      (r) => setDevices(r.items),
      () => setDevices([]),
    )

  useEffect(() => {
    void load()
  }, [])

  const revoke = async (device: Device) => {
    setBusy(device.id)
    try {
      await api('v1/auth/revoke', { deviceId: device.id })
      await load()
      toast(`Revoked ${device.name}`)
    } catch (error) {
      toast((error as Error).message, { type: 'error' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="card" id="devices">
      <h2>
        <Laptop size={18} /> Connected devices
      </h2>
      <p className="hint">
        Desktop, mobile and CLI clients signed in through the v1 Sync API.
      </p>
      {devices && devices.length > 0 && (
        <ul className="addressRows">
          {devices.map((d) => (
            <li key={d.id} className="addressRow">
              <span className="addressMain">
                <b>{d.name}</b>
                <small className="hint">
                  {d.clientId} · Added {ago(d.createdAt)}
                  {d.lastUsedAt ? ` · Active ${ago(d.lastUsedAt)}` : ''}
                </small>
              </span>
              <Button
                className="ghost small"
                disabled={busy === d.id}
                onClick={() => void revoke(d)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      {devices && !devices.length && (
        <p className="hint">No devices connected yet.</p>
      )}
    </section>
  )
}
