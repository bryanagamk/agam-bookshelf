/**
 * Entries that must survive closing the tab, in localStorage. Without storage they live as long as
 * the page. Works with `useSyncExternalStore`: a snapshot only changes together with its content.
 */
export class LocalRecord<T extends object> {
  readonly #key: string
  readonly #isValid: (value: Partial<T>) => boolean
  readonly #listeners = new Set<() => void>()
  #entries: Readonly<Record<string, T>>
  #storageFailed = false

  constructor(key: string, isValid: (value: Partial<T>) => boolean) {
    this.#key = key
    this.#isValid = isValid
    this.#entries = this.#read()
  }

  readonly snapshot = (): Readonly<Record<string, T>> => this.#entries

  readonly subscribe = (listener: () => void): (() => void) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== this.#key && event.key !== null) return
      this.#entries = this.#read()
      listener()
    }
    this.#listeners.add(listener)
    window.addEventListener('storage', onStorage)
    return () => {
      this.#listeners.delete(listener)
      window.removeEventListener('storage', onStorage)
    }
  }

  get(name: string): T | undefined {
    return this.#entries[name]
  }

  put(name: string, value: T): void {
    this.#write({ ...this.#read(), [name]: value })
  }

  remove(name: string): void {
    if (!this.#entries[name]) return
    this.#write(Object.fromEntries(Object.entries(this.#read()).filter(([key]) => key !== name)))
  }

  /** Another tab may have written since. */
  #read(): Readonly<Record<string, T>> {
    if (this.#storageFailed) return this.#entries
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(this.#key) ?? '{}')
      if (typeof stored !== 'object' || stored === null) return {}
      return Object.fromEntries(
        Object.entries(stored).filter(
          ([, value]) => typeof value === 'object' && value !== null && this.#isValid(value as T),
        ),
      ) as Record<string, T>
    } catch {
      return this.#entries ?? {}
    }
  }

  #write(entries: Record<string, T>): void {
    this.#entries = entries
    try {
      if (Object.keys(entries).length === 0) localStorage.removeItem(this.#key)
      else localStorage.setItem(this.#key, JSON.stringify(entries))
      this.#storageFailed = false
    } catch {
      this.#storageFailed = true // private mode or full
    }
    this.#listeners.forEach((notify) => notify())
  }
}
