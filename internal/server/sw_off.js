// Served as /sw.js when SERVICE_WORKER=off (docs/runbook.md). It replaces the service worker that a
// browser has, deletes the files that worker stored, and removes itself. It has no `fetch` handler,
// so every request goes to the server. Open pages are not reloaded, and only the caches of the app
// files are deleted: books that people keep for offline have another name.
//
// Chromium can keep it waiting for up to half a minute while the old worker is busy, or until the app
// is opened the next time. Calling skipWaiting() again does not reliably shorten that (AB-062).
async function remove() {
  const names = await caches.keys()
  const mine = names.filter((name) => name.startsWith('agam-app-'))
  await Promise.all(mine.map((name) => caches.delete(name)))
  await self.registration.unregister()
}
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(remove()))
// While another tab is open, the browser only removes it when that tab closes. A page that is opened
// meanwhile registers /sw.js, which calls the removal off, and then sends this message.
self.addEventListener('message', (event) => event.waitUntil(remove()))
