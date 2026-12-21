self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const path = event.notification.data?.target;
  if (typeof path !== 'string' || !/^(?:\/trip\/[0-9a-f-]{36}(?:\/chat)?|\/find\?alert=[0-9a-f-]{36}|\/find\?notice=alert-expired(?:&renew=[0-9a-f-]{36})?)$/i.test(path)) return;
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
    const existing = clients.find(client => client.url === target);
    if (existing) return existing.focus();
    return self.clients.openWindow(target);
  }));
});
