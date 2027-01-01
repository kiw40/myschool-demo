self.addEventListener('push', (event) => {
  let data = { title: 'MySchool', body: 'You have a new school message.', url: './#/inbox' }
  try {
    if (event.data) data = { ...data, ...event.data.json() }
  } catch {
    if (event.data) data.body = event.data.text()
  }
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    data: { url: data.url || './#/inbox' },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data?.url || './#/inbox'
  event.waitUntil(self.clients.openWindow(url))
})
