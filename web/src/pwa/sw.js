/* global VERSION, FILES */
// Service worker: membuka aplikasi tanpa internet. scripts/service-worker.ts menambahkan dua baris di
// atas berkas ini saat build: `VERSION` (sidik jari build) dan `FILES` (berkas aplikasi).
//
// - Halaman: dari perangkat, supaya layar pembukanya langsung tampil; server diperiksa sesudahnya. Versi
//   baru sampai lewat `/sw.js` yang baru, dan src/pwa/updates.ts memindahkan halaman yang terbuka.
//   Dari server dulu bila halamannya dimuat ulang, atau bila salinan di perangkat tidak lengkap.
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
/** Alamat yang dijawab server dengan hal lain: berkas (berakhiran, mis. `.txt`) dan status server. */
const NOT_A_PAGE = /\.[^/]*$|^\/healthz$/

/**
 * Server yang belum menjawab selama ini dianggap tidak terjangkau. JANGAN dihapus: service worker yang
 * tidak pernah menjawab navigasi membuat aplikasi tidak bisa dibuka, dan browser baru
 * memeriksa `/sw.js` sesudah navigasinya dijawab. Jadi `SERVICE_WORKER=off` pun tidak bisa menolongnya. Apa pun
 * yang ditambahkan di jalur ini (mis. IndexedDB) harus punya batas waktu juga.
 */
const PAGE_TIMEOUT_MS = 4000
/** Bila aplikasi sendiri yang meminta versi server. Halaman yang lama masih tampil selama menunggu. */
const RELOAD_TIMEOUT_MS = 10_000
/**
 * Tanpa salinan di perangkat hanya server yang bisa menolong, jadi ditunggu lebih lama. Sesudah itu
 * `NO_ANSWER`: aplikasi yang dibuka dari layar utama tidak punya tombol muat ulang dari browser.
 */
const NO_COPY_TIMEOUT_MS = 25_000
/** Membaca salinan biasanya beberapa milidetik. Penyimpanan yang macet tidak boleh menahan halaman. */
const COPY_TIMEOUT_MS = 1000

/**
 * Satu unduhan yang tidak pernah selesai menahan seluruh pemasangan, juga sesudah halaman dimuat ulang.
 * Batas ini per berkas, dan `PARALLEL` berkas berbagi koneksi. Bila keempatnya sebesar yang terbesar
 * (sekitar 330 KB), semuanya masih sampai dengan 11 KB per detik; yang sudah sampai tidak diulang.
 */
const DOWNLOAD_TIMEOUT_MS = 120_000

/** Tidak boleh memuat apa pun: server tidak menjawab. Warnanya sama dengan layar pembuka di index.html. */
const NO_ANSWER_SCRIPT = `
  try {
    const theme = localStorage.getItem('agam.theme')
    if (theme === 'dark' || theme === 'light') document.documentElement.style.colorScheme = theme
  } catch {}
  addEventListener('DOMContentLoaded', () => {
    document.querySelector('button').onclick = () => location.reload()
  })
`
/** Sidik jari `NO_ANSWER_SCRIPT`; sw.test.ts menyebutkan yang benar bila berubah. */
const NO_ANSWER_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-hgDAaYafC1XZvIOgbUcH5p97lI8KF5tXDZe0ziq09eI='"
const NO_ANSWER = `<!doctype html>
<html lang="id">
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<title>Agam Bookshelf</title>
<style>
  :root {
    color-scheme: light dark;
    background: Canvas;
    background: light-dark(#fdfefd, #181d1b);
    color: CanvasText;
    font: 400 16px/24px system-ui, sans-serif;
  }
  body {
    display: grid;
    place-content: center;
    justify-items: center;
    min-height: 100dvh;
    box-sizing: border-box;
    margin: 0;
    padding: 24px;
    text-align: center;
  }
  h1 { margin: 0; font-size: 18px; }
  p { max-width: 320px; margin: 4px 0 20px; }
  button {
    padding: 12px 20px;
    border: 0;
    border-radius: 24px;
    background: #10614d;
    background: light-dark(#10614d, #81d8bb);
    color: #fff;
    color: light-dark(#fff, #181d1b);
    font: inherit;
    font-weight: 500;
  }
  button:focus-visible { outline: 2px solid; outline-offset: 2px; }
</style>
<script>${NO_ANSWER_SCRIPT}</script>
<main>
  <h1>Server belum menjawab</h1>
  <p>Periksa internet, lalu muat ulang.</p>
  <button type="button">Muat ulang</button>
</main>
</html>`

const files = new Set(FILES)

self.addEventListener('install', (event) => {
  event.waitUntil(store().then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(removeOldVersions().then(() => self.clients.claim()))
})

/** Permintaan dari src/lib/reload.ts atau public/boot.js untuk navigasi berikutnya. */
let reload

self.addEventListener('message', (event) => {
  // `claim` di atas melewatkan halaman yang saat itu masih dimuat; halaman itu memintanya sendiri.
  if (event.data === 'claim') event.waitUntil(self.clients.claim())
  if (event.data?.type === 'version') event.ports[0]?.postMessage(VERSION)
  if (event.data?.type !== 'reload') return
  const { build, isBroken } = event.data
  // Versi yang dicari sudah ada di sini, jadi server tidak perlu ditunggu selama itu. Browser yang
  // menandai muat ulangnya sendiri (Chromium) tetap bertanya, paling lama `PAGE_TIMEOUT_MS`.
  if (build !== VERSION) reload = { isBroken, until: Date.now() + RELOAD_TIMEOUT_MS }
  event.ports[0]?.postMessage('siap')
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return
  if (request.mode === 'navigate') event.respondWith(openPage(event, url))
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
  // Browser menolak halaman hasil pengalihan sebagai jawaban navigasi.
  if (!response.ok || response.redirected) throw new Error(`${response.status} untuk ${url}`)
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

const after = (ms, answer) => new Promise((resolve) => setTimeout(() => resolve(answer()), ms))

/** `undefined` bila gagal atau belum selesai selama itu. */
const within = (ms, work) => Promise.race([work.catch(() => undefined), after(ms, () => undefined)])

const storedPage = () => caches.match(PAGE, { cacheName: CACHE, ignoreVary: true })

/**
 * Halaman yang tersimpan, hanya bila semua berkasnya masih ada. Yang hilang mungkin sudah tidak ada di
 * server, jadi salinan seperti itu baru dipakai bila server tidak menolong: lebih baik satu bagian yang
 * gagal dimuat daripada aplikasi yang tidak terbuka.
 */
async function completeCopy() {
  const page = await storedPage()
  if (!page) return undefined
  const stored = new Set()
  for (const { url } of await (await caches.open(CACHE)).keys()) {
    const { pathname, search } = new URL(url)
    stored.add(pathname + search)
  }
  return FILES.every((url) => stored.has(url)) ? page : undefined
}

async function openPage(event, url) {
  const { request } = event
  const asked = reload && Date.now() < reload.until ? reload : undefined
  reload = undefined
  // Tidak semua browser mengatakannya; karena itu tombol di aplikasi memintanya dengan pesan.
  const isReload =
    asked || request.isReloadNavigation || request.cache === 'no-cache' || request.cache === 'reload'
  if (!isReload && !NOT_A_PAGE.test(url.pathname)) {
    const copy = await within(COPY_TIMEOUT_MS, completeCopy())
    if (copy) {
      event.waitUntil(checkServer(copy.headers.get('ETag')).catch(() => {}))
      return copy
    }
  }
  const network = fetch(request)
  const complete = (answer) => event.waitUntil(keepComplete(answer.clone()).catch(() => {}))
  const answer = await within(asked ? RELOAD_TIMEOUT_MS : PAGE_TIMEOUT_MS, network)
  if (answer && answer.status < 500) {
    // Aplikasi atau halamannya gagal berjalan: mungkin salinannya rusak. Baru dibuang sesudah server menjawab.
    if (asked?.isBroken && answer.ok) await within(COPY_TIMEOUT_MS, removeCopies())
    complete(answer)
    return answer
  }
  const copy = await within(COPY_TIMEOUT_MS, storedPage())
  if (copy ?? answer) return copy ?? answer
  // Tanpa internet `network` gagal, dan browser sendiri yang mengatakannya.
  const late = network.then((answer) => {
    complete(answer)
    return answer
  })
  return Promise.race([late, after(NO_COPY_TIMEOUT_MS, noAnswer)])
}

const noAnswer = () =>
  new Response(NO_ANSWER, {
    status: 504,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': NO_ANSWER_POLICY,
    },
  })

/**
 * Semua versi, karena `store` menyalin berkas yang sama dari versi lain, juga yang rusak. Kecuali selagi
 * versi berikutnya dipasang atau menunggu giliran: tanpa isinya ia tetap mengambil alih, dan aplikasi
 * tidak terbuka tanpa internet. Bila yang disalinnya rusak juga, "Muat ulang" sesudah itu membuangnya.
 * Ditanyakan sesudah `keys`, supaya yang baru mulai dipasang tidak terlewat.
 */
async function removeCopies() {
  const all = (await caches.keys()).filter((name) => name.startsWith(PREFIX))
  const { installing, waiting } = self.registration
  const names = installing || waiting ? [CACHE] : all
  await Promise.all(names.map((name) => caches.delete(name)))
}

/**
 * Sesudah halaman dijawab dari perangkat. Batas waktunya: pengganti service worker ini menunggunya.
 *
 * Bila versinya lain, jangan memanggil `registration.update()` di sini. Service worker ini bisa jadi
 * diganti selagi halamannya memuat berkasnya, dan di Chromium semuanya lalu gagal: halaman itu macet di
 * layar pembuka. Browser sendiri, dan src/pwa/updates.ts, mencari yang baru sesudah halamannya dimuat.
 */
async function checkServer(etag) {
  const answer = await fetch(PAGE, { cache: 'no-cache', signal: AbortSignal.timeout(RELOAD_TIMEOUT_MS) })
  if (!answer.ok || answer.redirected) return
  if (answer.headers.get('ETag') === etag) await keepHeaders(answer)
}

/** Browser bisa membuang isi cache. */
async function keepComplete(answer) {
  const copy = await completeCopy()
  if (!copy) return store()
  const etag = answer.headers.get('ETag')
  if (etag && etag === copy.headers.get('ETag')) await keepHeaders(answer)
}

/** Server bisa mengganti header (CSP) tanpa versi baru. */
async function keepHeaders(answer) {
  // `open` akan membuatnya lagi bila sudah dihapus `SERVICE_WORKER=off`.
  if (await caches.has(CACHE)) await (await caches.open(CACHE)).put(PAGE, answer)
}

async function openFile(request) {
  const options = { ignoreVary: true }
  return (
    (await caches.match(request, { ...options, cacheName: CACHE })) ??
    (await caches.match(request, options)) ??
    fetch(request)
  )
}
