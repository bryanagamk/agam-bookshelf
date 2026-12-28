import { pendingChanged } from '@/lib/pending'
import { onAccountLeft, setUnsavedWork } from '@/lib/unsaved-work'

/** Records with entries that are only in memory. */
const unstored = new Set<{ userId: number; forget: () => void }>()
onAccountLeft((keep) => unstored.forEach((record) => record.userId !== keep && record.forget()))

/**
 * Entries that must survive closing the tab, in localStorage and shared by all tabs. Without
 * storage they live as long as the page. Works with `useSyncExternalStore`: a snapshot only changes
 * together with its content.
 */
export class LocalRecord<T extends object> {
  readonly #key: string
  readonly #isValid: (value: Partial<T>) => boolean
  readonly #onRemovedElsewhere: () => void
  readonly #listeners = new Set<() => void>()
  #entries: Readonly<Record<string, T>> = {}
  /** What `#entries` was read from. */
  #raw: string | null = null
  #storageFailed = false

  constructor(
    readonly userId: number,
    key: string,
    isValid: (value: Partial<T>) => boolean,
    onRemovedElsewhere: () => void = () => {},
  ) {
    this.#key = key
    this.#isValid = isValid
    this.#onRemovedElsewhere = onRemovedElsewhere
    this.#sync()
  }

  /** False when what was put last is lost with the page: private mode, or storage is full. */
  get isPersistent(): boolean {
    return !this.#storageFailed
  }

  /** What is left of an entry when the page is closed: nothing, or an older one if storage is full. */
  stored(name: string): T | undefined {
    try {
      return this.#parse(localStorage.getItem(this.#key))[name]
    } catch {
      return undefined
    }
  }

  readonly snapshot = (): Readonly<Record<string, T>> => this.#entries

  readonly subscribe = (listener: () => void): (() => void) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== this.#key && event.key !== null) return
      this.#sync()
      listener()
      const left = this.#parse(event.newValue)
      if (Object.keys(this.#parse(event.oldValue)).some((name) => !left[name]))
        this.#onRemovedElsewhere()
    }
    // Other tabs may have written while nobody was listening here.
    this.#sync()
    this.#listeners.add(listener)
    window.addEventListener('storage', onStorage)
    return () => {
      this.#listeners.delete(listener)
      window.removeEventListener('storage', onStorage)
    }
  }

  get(name: string): T | undefined {
    this.#sync()
    return this.#entries[name]
  }

  /** Like `snapshot`, but with what another tab has written just now. */
  all(): Readonly<Record<string, T>> {
    this.#sync()
    return this.#entries
  }

  put(name: string, value: T): void {
    this.#sync()
    this.#write({ ...this.#entries, [name]: value })
  }

  remove(name: string): void {
    this.#sync()
    if (!this.#entries[name]) return
    this.#write(Object.fromEntries(Object.entries(this.#entries).filter(([key]) => key !== name)))
  }

  /**
   * Its user has left: nobody else may see them, or be kept waiting for them. Only for what could
   * not be stored, which the user was told; everything else waits in the storage for its user.
   */
  forget(): void {
    this.#entries = {}
    this.#raw = null
    this.#storageFailed = false
    setUnsavedWork(this.#key, false)
    unstored.delete(this)
    this.#listeners.forEach((notify) => notify())
  }

  /** Another tab may have written since. */
  #sync(): void {
    if (this.#storageFailed) return
    try {
      const raw = localStorage.getItem(this.#key)
      if (raw === this.#raw) return
      this.#entries = this.#parse(raw)
      this.#raw = raw
    } catch {
      // Storage is blocked: what is in memory is all there is.
    }
  }

  #parse(raw: string | null): Record<string, T> {
    try {
      const stored: unknown = JSON.parse(raw ?? '{}')
      if (typeof stored !== 'object' || stored === null) return {}
      return Object.fromEntries(
        Object.entries(stored).filter(
          ([, value]) => typeof value === 'object' && value !== null && this.#isValid(value as T),
        ),
      ) as Record<string, T>
    } catch {
      return {}
    }
  }

  #write(entries: Record<string, T>): void {
    this.#entries = entries
    try {
      const raw = Object.keys(entries).length === 0 ? null : JSON.stringify(entries)
      if (raw === null) localStorage.removeItem(this.#key)
      else localStorage.setItem(this.#key, raw)
      this.#raw = raw
      this.#storageFailed = false
    } catch {
      this.#storageFailed = true
    }
    // Then a reload would lose it, e.g. the text of a note when the storage is full.
    const isUnstored = this.#storageFailed && Object.keys(entries).length > 0
    setUnsavedWork(this.#key, isUnstored)
    if (isUnstored) unstored.add(this)
    else unstored.delete(this)
    this.#listeners.forEach((notify) => notify())
    pendingChanged()
  }
}
