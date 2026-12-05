// The phone page's service worker: shows Hopd's push messages and opens the page when one is tapped.
self.addEventListener('push', event => {
  const message = event.data ? event.data.json() : { title: 'Hopd' };
  event.waitUntil(self.registration.showNotification(message.title, {
    body: message.body, tag: message.tag, renotify: true, icon: 'icon.png', badge: 'badge.png', vibrate: [200, 100, 200],
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(open => (open.length ? open[0].focus() : self.clients.openWindow('/'))));
});
