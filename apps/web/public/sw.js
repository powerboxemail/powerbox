// Powerbox PWA Service Worker: shell caching (never /api/*) and Web Push notifications.
// Files under /assets/ are left to the browser's own cache, which keeps them for
// good (see _headers). v1 kept a copy of every deploy's; a new name drops it.
const SHELL_CACHE = 'powerbox-shell-v2'
const SHELL_URLS = ['/favicon.svg', '/manifest.webmanifest']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  // Never cache private mail API endpoints or auth routes.
  if (url.pathname.startsWith('/api/')) return
  if (SHELL_URLS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const network = fetch(req)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone()
              caches.open(SHELL_CACHE).then((c) => c.put(req, copy))
            }
            return res
          })
          .catch(() => cached)
        return cached || network
      }),
    )
  }
})

self.addEventListener('push', (event) => {
  let data = { title: 'New mail', body: 'You have a new message in powerbox.', url: '/mail/inbox', tag: 'powerbox-mail' }
  if (event.data) {
    try {
      const parsed = event.data.json()
      data = {
        title: parsed.title || data.title,
        body: parsed.body || data.body,
        url: parsed.url || (parsed.threadId ? `/mail/inbox/${encodeURIComponent(parsed.threadId)}` : data.url),
        tag: parsed.threadId || data.tag,
      }
    } catch {
      const text = event.data.text()
      if (text) data.body = text
    }
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/favicon.svg',
      badge: '/favicon.svg',
      tag: data.tag,
      data: { url: data.url },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const targetUrl = (event.notification.data && event.notification.data.url) || '/mail/inbox'
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          if (new URL(client.url).origin === self.location.origin) {
            client.focus()
            if ('navigate' in client) return client.navigate(targetUrl)
            return client
          }
        }
        return self.clients.openWindow(targetUrl)
      }),
  )
})
