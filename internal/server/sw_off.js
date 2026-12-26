// Served as /sw.js when SERVICE_WORKER=off (docs/runbook.md). It replaces the service worker that a
// browser has, deletes the files that worker stored, and removes itself. It has no `fetch` handler,
// so every request goes to the server. Open pages are not reloaded, and only the caches of the app
// files are deleted: books that people keep for offline have another name.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      const mine = names.filter((name) => name.startsWith('agam-app-'))
      await Promise.all(mine.map((name) => caches.delete(name)))
      await self.registration.unregister()
    })(),
  )
})
