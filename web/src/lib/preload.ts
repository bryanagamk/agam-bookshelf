/** Yang sudah selesai atau sedang berjalan. Yang gagal tidak dicatat, jadi diminta lagi. */
const done = new Map<string, Promise<unknown>>()
// Dari index.html. Tanpa itu kode ini tidak berjalan.
for (const element of document.querySelectorAll('link[href],script[src]'))
  done.set(element.getAttribute('href') ?? element.getAttribute('src')!, Promise.resolve())

/**
 * Yang ikut menunggu permintaan orang lain, dan itu gagal, meminta sekali lagi: permintaan itu mungkin
 * dari sebelum tekanan ini, mis. sisa percobaan yang sudah gagal karena berkas lain.
 */
function once(name: string, start: () => Promise<unknown>, mayJoin = true): Promise<unknown> {
  const running = done.get(name)
  if (running) return mayJoin ? running.catch(() => once(name, start, false)) : running
  const work = start()
  done.set(name, work)
  work.catch(() => done.delete(name))
  return work
}

async function download(url: string): Promise<void> {
  try {
    const response = await fetch(url)
    // HTML: halaman masuk Wi-Fi umum, yang menjawab 200 untuk alamat apa pun.
    if (!response.ok || response.headers.get('Content-Type')?.includes('html')) throw response.status
    // Sampai selesai: `import()` sesudah ini mengambilnya dari cache browser.
    await response.arrayBuffer()
  } catch (cause) {
    // Kalimat Chromium, yang dikenali `CHUNK_FAILED`.
    throw new TypeError(`Failed to fetch dynamically imported module: ${url}`, { cause })
  }
}

const isStyle = (url: string) => url.endsWith('.css')

const addStyle = (href: string) =>
  new Promise((resolve, reject) => {
    if (document.querySelector(`link[href="${href}"]`)) return resolve(null)
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href })
    link.onload = resolve
    link.onerror = () => {
      link.remove()
      reject(new Error(`Unable to preload CSS for ${href}`))
    }
    document.head.append(link)
  })

/** Semuanya diminta sekaligus. Tanpa ini browser menemukannya bertingkat, dari import di dalamnya. */
const addHint = (href: string) =>
  document.head.append(
    Object.assign(document.createElement('link'), { rel: 'modulepreload', href }),
  )

let isCareful = false

/**
 * Untuk yang bisa dicoba lagi tanpa memuat ulang halaman, mis. dialog dan menu. Chromium mengingat
 * modul yang gagal diunduh, juga lewat `<link>`, sampai halamannya dimuat ulang: `import()` berikutnya
 * langsung gagal tanpa meminta apa pun. Karena itu berkas yang belum dipakai halaman ini diunduh dulu
 * dengan `fetch`, yang tidak mengingat kegagalan, dan baru di-import setelah semuanya sampai.
 *
 * Tidak untuk halaman: mengunduh lalu mengambilnya lagi dari cache lebih lambat, dan halaman yang
 * gagal memang harus dimuat ulang. `import()` harus dipanggil langsung di `load`, sebelum `await`.
 */
export function careful<T>(load: () => Promise<T>): Promise<T> {
  isCareful = true
  try {
    return load()
  } finally {
    isCareful = false
  }
}

/** Pengganti pembantu bawaan Vite untuk setiap `import()` di hasil build (scripts/retry-imports.ts). */
export async function preload<T>(load: () => Promise<T>, paths: string[] = []): Promise<T> {
  const urls = paths.map((path) => `/${path}`)
  try {
    if (isCareful) await Promise.all(urls.map((url) => once(url, () => download(url))))
    else urls.filter((url) => !isStyle(url) && !done.has(url)).forEach(addHint)
    // Setelah semuanya ada, supaya urutannya di halaman tidak bergantung pada yang lebih cepat.
    await Promise.all(urls.filter(isStyle).map((url) => once(`gaya ${url}`, () => addStyle(url))))
    const module = await load()
    for (const url of urls) if (!done.has(url)) done.set(url, Promise.resolve())
    return module
  } catch (error) {
    // Nama dari Vite; didengar pwa/updates.ts.
    window.dispatchEvent(new Event('vite:preloadError'))
    throw error
  }
}
