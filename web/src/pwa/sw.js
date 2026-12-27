/* global VERSION, FILES */
// Service worker: membuka aplikasi tanpa internet. scripts/service-worker.ts menambahkan dua baris di
// atas berkas ini saat build: `VERSION` (sidik jari build) dan `FILES` (berkas aplikasi).
//
// - Halaman: dari server; dari perangkat hanya bila server tidak terjangkau. Jadi versi baru selalu
//   sampai, juga bila berkas ini sendiri bermasalah.
// - Berkas aplikasi: dari perangkat dulu. Namanya memuat sidik jari isinya, jadi versi lama dan baru
//   tidak pernah tertukar.
// - Selain itu (`/api`, PDF, sampul, unggahan): tidak disentuh sama sekali.
//
// Mematikannya dari server: docs/runbook.md.

/** Satu cache per versi. Awalan ini juga dipakai internal/server/sw_off.js. */
const PREFIX = 'agam-app-'
const CACHE = PREFIX + VERSION
const PAGE = '/'
const PARALLEL = 4
/**
 * Server yang belum menjawab selama ini dianggap tidak terjangkau. JANGAN dihapus: service worker yang
 * tidak pernah menjawab navigasi membuat aplikasi tidak bisa dibuka, dan browser baru
 * memeriksa `/sw.js` sesudah navigasinya dijawab. Jadi `SERVICE_WORKER=off` pun tidak bisa menolongnya. Apa pun
 * yang ditambahkan di jalur ini (mis. IndexedDB) harus punya batas waktu juga.
 */
const PAGE_TIMEOUT_MS = 4000

/**
 * Satu unduhan yang tidak pernah selesai menahan seluruh pemasangan, juga sesudah halaman dimuat ulang.
 * Batas ini per berkas, dan `PARALLEL` berkas berbagi koneksi. Bila keempatnya sebesar yang terbesar
 * (sekitar 330 KB), semuanya masih sampai dengan 11 KB per detik; yang sudah sampai tidak diulang.
 */
const DOWNLOAD_TIMEOUT_MS = 120_000

const files = new Set(FILES)

self.addEventListener('install', (event) => {
  event.waitUntil(store().then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(removeOldVersions().then(() => self.clients.claim()))
})

// `claim` di atas melewatkan halaman yang saat itu masih dimuat; halaman itu memintanya sendiri.
self.addEventListener('message', (event) => {
  if (event.data === 'claim') event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return
  if (request.mode === 'navigate') event.respondWith(openPage(event))
  else if (url.pathname.startsWith('/assets/') || files.has(url.pathname + url.search))
    event.respondWith(openFile(request))
})

/** Yang sudah tersimpan tidak diunduh lagi, jadi pemasangan yang terputus melanjutkan sisanya. */
async function store() {
  const cache = await caches.open(CACHE)
  const waiting = [...FILES]
  async function work() {
    for (let url = waiting.shift(); url; url = waiting.shift()) {
      if (await cache.match(url, { ignoreVary: true })) continue
      const isNamedByContent = url.startsWith('/assets/')
      const known = isNamedByContent && (await caches.match(url, { ignoreVary: true }))
      await cache.put(url, known || (await download(url, isNamedByContent ? 'default' : 'no-cache')))
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, work))
  // Terakhir: halaman yang tersimpan berarti semua berkasnya ada.
  const page = await download(PAGE, 'no-cache')
  if (!(await page.clone().text()).includes(VERSION)) throw new Error('Server sudah memakai versi lain')
  await cache.put(PAGE, page)
}

async function download(url, cache) {
  const response = await fetch(url, {
    cache,
    priority: 'low',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`${response.status} untuk ${url}`)
  return response
}

/**
 * Versi sebelumnya disimpan juga: tab yang masih memakainya bisa memuat sisa halamannya, yang sudah
 * tidak ada di server.
 */
async function removeOldVersions() {
  const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX))
  const mine = names.indexOf(CACHE)
  let previous
  const unfinished = []
  for (const [index, name] of names.entries()) {
    if (index === mine) continue
    if (await caches.match(PAGE, { cacheName: name })) previous = name
    // Dibuat sesudah versi ini: mungkin sedang diunduh oleh versi berikutnya.
    else if (index > mine) unfinished.push(name)
  }
  const keep = [CACHE, previous, ...unfinished]
  await Promise.all(names.filter((name) => !keep.includes(name)).map((name) => caches.delete(name)))
}

const storedPage = () => caches.match(PAGE, { cacheName: CACHE, ignoreVary: true })

async function openPage(event) {
  const network = fetch(event.request)
  const answer = await Promise.race([
    network.catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, PAGE_TIMEOUT_MS)),
  ])
  if (answer && answer.status < 500) {
    event.waitUntil(keepComplete(answer.clone()).catch(() => {}))
    return answer
  }
  return (await storedPage()) ?? answer ?? network
}

/** Browser bisa membuang isi cache; server bisa mengganti header (CSP) tanpa versi baru. */
async function keepComplete(answer) {
  const stored = await storedPage()
  if (!stored) return store()
  const etag = answer.headers.get('ETag')
  if (etag && etag === stored.headers.get('ETag')) await (await caches.open(CACHE)).put(PAGE, answer)
}

async function openFile(request) {
  const options = { ignoreVary: true }
  return (
    (await caches.match(request, { ...options, cacheName: CACHE })) ??
    (await caches.match(request, options)) ??
    fetch(request)
  )
}
