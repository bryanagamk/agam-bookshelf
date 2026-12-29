/** Yang sudah selesai atau sedang berjalan. Yang gagal tidak dicatat, jadi diminta lagi. */
const done = new Map<string, Promise<unknown>>()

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
  // Sudah diminta oleh index.html.
  if (document.querySelector(`[href="${url}"],[src="${url}"]`)) return
  try {
    const response = await fetch(url)
    if (!response.ok) throw response.status
    // Sampai selesai: `import()` sesudah ini mengambilnya dari cache browser.
    await response.arrayBuffer()
  } catch (cause) {
    // Kalimat Chromium, yang dikenali `CHUNK_FAILED`.
    throw new TypeError(`Failed to fetch dynamically imported module: ${url}`, { cause })
  }
}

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

/**
 * Pengganti pembantu bawaan Vite untuk setiap `import()` di hasil build (scripts/retry-imports.ts).
 * Chromium mengingat modul yang gagal diunduh sampai halamannya dimuat ulang: `import()` berikutnya
 * langsung gagal tanpa meminta apa pun. Karena itu berkasnya diunduh dulu dengan `fetch`, yang tidak
 * mengingat kegagalan, dan baru di-import setelah semuanya sampai.
 */
export async function preload<T>(load: () => Promise<T>, paths: string[] = []): Promise<T> {
  const urls = paths.map((path) => `/${path}`)
  try {
    await Promise.all(urls.map((url) => once(url, () => download(url))))
    // Setelah semuanya ada, supaya urutannya di halaman tidak bergantung pada yang lebih cepat.
    const styles = urls.filter((url) => url.endsWith('.css'))
    await Promise.all(styles.map((url) => once(`gaya ${url}`, () => addStyle(url))))
    return await load()
  } catch (error) {
    // Nama dari Vite; didengar pwa/updates.ts.
    window.dispatchEvent(new Event('vite:preloadError'))
    throw error
  }
}
