self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  let message;
  try { message=event.data?.json(); } catch { return; }
  if (!message || typeof message.body!=='string' || typeof message.tag!=='string') return;
  const target=message.target;
  if (typeof target!=='string'||target!=='/my-rides'&&target!=='/driver'&&!/^\/trip\/[0-9a-f-]{36}(?:\/chat)?$/i.test(target)) return;
  event.waitUntil(self.registration.getNotifications({tag:message.tag}).then(existing=>{
    if(existing.length)return;
    return self.registration.showNotification('RideNSync',{body:message.body,tag:message.tag,icon:'/ridensync.png',data:{target}});
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const path = event.notification.data?.target;
  if (typeof path !== 'string' || path!=='/my-rides' && path!=='/driver' && !/^(?:\/trip\/[0-9a-f-]{36}(?:\/chat)?|\/find\?alert=[0-9a-f-]{36}|\/find\?notice=alert-expired(?:&renew=[0-9a-f-]{36})?)$/i.test(path)) return;
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
    const existing = clients.find(client => client.url === target);
    if (existing) return existing.focus();
    return self.clients.openWindow(target);
  }));
});
