/**
 * Isi buku offline di IndexedDB. Dipilih di atas OPFS: menulis OPFS dari halaman baru didukung
 * Safari 26, sedangkan IndexedDB ada di semua iPhone yang bisa menjalankan aplikasi ini, dan satu
 * transaksi bisa menulis potongan berkas beserta catatan kemajuannya sekaligus. Potongan disimpan
 * sebagai ArrayBuffer, karena Blob di IndexedDB Safari punya riwayat bug.
 */
const NAME = 'agam-offline'
/** Naikkan hanya untuk menambah store. Tab versi lama menutup koneksinya sendiri (`versionchange`). */
const VERSION = 1

export type StoreName = 'books' | 'covers' | 'annotations' | 'chunks'

/** Safari kadang tidak pernah menjawab `open`; tab versi lain bisa menahannya. */
export const OPEN_TIMEOUT_MS = 5000

const STEP_MS = 250

/**
 * Seperti `setTimeout`, tetapi hanya menghitung waktu selama aplikasinya berjalan. Saat aplikasi yang
 * dibekukan dilanjutkan, `setTimeout` langsung habis, padahal jawabannya baru akan disampaikan.
 */
function afterRunning(ms: number, act: () => void): () => void {
  let left = ms
  let last = Date.now()
  const timer = setInterval(() => {
    const passed = Date.now() - last
    last += passed
    if (passed < 0 || passed > 8 * STEP_MS) return
    left -= passed
    if (left > 0) return
    clearInterval(timer)
    act()
  }, STEP_MS)
  return () => clearInterval(timer)
}

let opening: Promise<IDBDatabase> | null = null

/** Koneksi baru untuk yang berikutnya, kecuali sudah ada yang lebih baru dari `connection`. */
function forget(connection: Promise<IDBDatabase>): void {
  if (opening === connection) opening = null
}

function open(): Promise<IDBDatabase> {
  if (opening) return opening
  const connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION)
    const stop = afterRunning(OPEN_TIMEOUT_MS, () => reject(new Error('IndexedDB tidak menjawab')))
    request.onupgradeneeded = () => {
      const db = request.result
      const add = (name: StoreName, keyPath?: string[]) => {
        if (!db.objectStoreNames.contains(name))
          db.createObjectStore(name, keyPath ? { keyPath } : undefined)
      }
      add('books', ['user', 'id'])
      // Kuncinya [user, buku], dan untuk potongan berkas [user, buku, nomor].
      add('covers')
      add('annotations')
      add('chunks')
    }
    request.onerror = () => {
      stop()
      reject(asError(request.error))
    }
    request.onsuccess = () => {
      stop()
      const db = request.result
      db.onversionchange = () => {
        db.close()
        forget(connection)
      }
      db.onclose = () => forget(connection)
      resolve(db)
    }
  }).catch((error: unknown) => {
    forget(connection)
    throw error
  })
  opening = connection
  return connection
}

const asError = (error: DOMException | null) => error ?? new Error('IndexedDB gagal')

export type Stores = Record<StoreName, IDBObjectStore>

/**
 * Selesai setelah semuanya benar-benar tertulis. `use` memberi nilai lewat request terakhirnya.
 * `limit`: gagal bila belum selesai dalam waktu ini; berikutnya memakai koneksi baru.
 */
export async function transact<T>(
  names: StoreName[],
  mode: IDBTransactionMode,
  use: (stores: Stores, done: (value: T) => void, fail: (error: Error) => void) => void,
  limit?: number,
): Promise<T> {
  let connection = open()
  let db = await connection
  let transaction: IDBTransaction
  try {
    transaction = db.transaction(names, mode)
  } catch {
    // Koneksinya ditutup browser selagi aplikasi di latar belakang.
    forget(connection)
    connection = open()
    db = await connection
    transaction = db.transaction(names, mode)
  }
  return new Promise<T>((resolve, reject) => {
    let value: T
    let failure: Error | null = null
    const stop =
      limit &&
      afterRunning(limit, () => {
        forget(connection)
        reject(new Error('IndexedDB tidak menjawab'))
        db.close()
      })
    transaction.oncomplete = () => {
      if (stop) stop()
      resolve(value)
    }
    transaction.onabort = () => {
      if (stop) stop()
      reject(failure ?? asError(transaction.error))
    }
    const stores = Object.fromEntries(names.map((name) => [name, transaction.objectStore(name)]))
    use(
      stores as Stores,
      (result) => {
        value = result
      },
      (error) => {
        failure = error
        transaction.abort()
      },
    )
  })
}

/** Semua kunci yang diawali bagian ini. Array lebih besar dari angka apa pun di IndexedDB. */
export const under = (...prefix: number[]) => IDBKeyRange.bound(prefix, [...prefix, []])

export const isFull = (error: unknown) =>
  (error as Error | null)?.name === 'QuotaExceededError'
