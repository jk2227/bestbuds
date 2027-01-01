// Shows push notifications, and opens the right page when one is tapped.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let message = {}
  try {
    message = event.data.json()
  } catch {
    // Browsers require something to be shown for every push.
  }
  event.waitUntil(
    self.registration.showNotification('bestbuds', {
      body: message.body ?? 'Something new is waiting for you.',
      tag: message.tag,
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      data: { url: message.url ?? '/notifications' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url ?? '/', self.location.origin)
  if (url.origin !== self.location.origin) return
  event.waitUntil(open(url.href))
})

async function open(url) {
  const [existing] = await self.clients.matchAll({ type: 'window' })
  if (!existing) return self.clients.openWindow(url)
  await existing.focus().catch(() => {})
  return existing.navigate(url).catch(() => self.clients.openWindow(url))
}
