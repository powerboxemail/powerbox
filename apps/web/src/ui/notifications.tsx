import { Link, useNavigate } from '@tanstack/react-router'
import { Button } from '@ui-sdk/react/button'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover'
import { Bell } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../mail-api'
import type { Notification } from '../apps-model'
import { ago } from './data'
import { setCounts, useCounts } from './counts'

/** The bell in the sidebar: app notifications, newest first. */
export function Notifications() {
  const counts = useCounts()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Notification[] | null>(null)
  const unread = counts.notifications ?? 0
  useEffect(() => {
    if (!open) return
    let live = true
    api<{ items: Notification[] }>('notifications').then(
      (r) => live && setItems(r.items),
      () => live && setItems([]),
    )
    return () => {
      live = false
    }
  }, [open])
  const markAll = async () => {
    await api('notifications/read', {}).catch(() => {})
    setItems((list) => list?.map((n) => ({ ...n, read: true })) ?? null)
    setCounts({ ...counts, notifications: 0 })
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next && unread) void markAll()
      }}
    >
      <PopoverTrigger
        className="button ghost icon bell"
        aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'}
      >
        <Bell size={18} />
        {unread > 0 && <em className="count">{unread}</em>}
      </PopoverTrigger>
      <PopoverContent className="menu notifications">
        <div className="notificationsHead">
          <PopoverTitle>Notifications</PopoverTitle>
          <Link to="/apps" className="link" onClick={() => setOpen(false)}>
            Apps
          </Link>
        </div>
        {items === null ? (
          <p className="hint">Loading…</p>
        ) : items.length ? (
          <ul>
            {items.map((n) => (
              <li key={n.id} data-unread={!n.read || undefined}>
                <Button
                  className="notification"
                  disabled={!n.threadId}
                  onClick={() => {
                    setOpen(false)
                    if (n.threadId)
                      void navigate({
                        to: '/mail/$folder/$thread',
                        params: {
                          folder:
                            n.folder === 'sent' ||
                            n.folder === 'archive' ||
                            n.folder === 'quarantine'
                              ? n.folder
                              : 'inbox',
                          thread: n.threadId,
                        },
                      })
                  }}
                >
                  <b>{n.title}</b>
                  {n.body && <span>{n.body}</span>}
                  <small>
                    {n.appName} · {ago(n.at)}
                  </small>
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">
            Nothing yet. Apps you install can notify you here.
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
