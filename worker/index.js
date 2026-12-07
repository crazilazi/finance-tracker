// Added to the generated service worker by next-pwa (its "custom worker").
// Shows reminders that arrive as push messages; see src/lib/push.js for the sender.

const ICON = '/icons/icon-192x192.png';

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Finance Tracker';
  // Every push shows a notification: browsers require it, and Safari withdraws
  // the permission from a site whose pushes stay silent.
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof data.body === 'string' ? data.body : '',
    tag: typeof data.tag === 'string' ? data.tag : 'reminders',
    icon: ICON,
    badge: ICON,
    data: { url: typeof data.url === 'string' ? data.url : '/' },
  }));
});

// Tapping a reminder brings the app forward, or opens it
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Only ever an address inside this app, whatever the message carried
  let target = self.location.origin + '/';
  try {
    const wanted = new URL(event.notification.data?.url || '/', self.location.origin);
    if (wanted.origin === self.location.origin) target = wanted.href;
  } catch { /* keep the start page */ }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) return client.focus();
    }
    return self.clients.openWindow(target);
  })());
});
