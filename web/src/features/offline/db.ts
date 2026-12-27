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

let opening: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION)
    const timer = setTimeout(() => reject(new Error('IndexedDB tidak menjawab')), OPEN_TIMEOUT_MS)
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
    request.onerror = () => reject(asError(request.error))
    request.onsuccess = () => {
      clearTimeout(timer)
      const db = request.result
      const forget = () => {
        opening = null
      }
      db.onversionchange = () => {
        db.close()
        forget()
      }
      db.onclose = forget
      resolve(db)
    }
  }).catch((error: unknown) => {
    opening = null
    throw error
  })
  return opening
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
  let db = await open()
  let transaction: IDBTransaction
  try {
    transaction = db.transaction(names, mode)
  } catch {
    // Koneksinya ditutup browser selagi aplikasi di latar belakang.
    opening = null
    db = await open()
    transaction = db.transaction(names, mode)
  }
  return new Promise<T>((resolve, reject) => {
    let value: T
    let failure: Error | null = null
    const timer =
      limit &&
      setTimeout(() => {
        opening = null
        reject(new Error('IndexedDB tidak menjawab'))
        db.close()
      }, limit)
    transaction.oncomplete = () => {
      clearTimeout(timer)
      resolve(value)
    }
    transaction.onabort = () => {
      clearTimeout(timer)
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
