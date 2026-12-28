import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/**
 * Radix hanya mengembalikan fokus ke `<DialogTrigger>`. Dialog di aplikasi ini umumnya dibuka lewat
 * state (`open`), jadi pembukanya dicatat sendiri: pasang `<OpenerProbe>` di dalam konten dialog dan
 * `restore` sebagai `onCloseAutoFocus`.
 */
export function useReturnFocus() {
  const opener = useRef<Element | null>(null)
  const remember = useCallback((element: Element | null) => {
    opener.current = element
  }, [])
  const restore = useCallback((event: Event) => {
    if (event.defaultPrevented) return
    event.preventDefault()
    const target = resolveOpener(opener.current)
    // Setelah berpindah halaman, fokusnya ada di seluruh isi halaman: itu bukan alasan untuk menggulir.
    target?.focus({ preventScroll: target.id === 'main' })
    // Pembuka sudah hilang (mis. baris yang dihapus): jangan jatuhkan fokus ke <body>.
    if (!target || document.activeElement !== target)
      document.getElementById('main')?.focus({ preventScroll: true })
  }, [])
  return { remember, restore }
}

function resolveOpener(element: Element | null): HTMLElement | null {
  if (!(element instanceof HTMLElement) || element === document.body) return null
  if (element.isConnected) return element
  // Dibuka dari item menu, yang ikut hilang bersama menunya: kembali ke tombol menu.
  const triggerId = menuTriggers.get(element)
  return triggerId ? document.getElementById(triggerId) : null
}

/** Item menu → id tombol menunya; dicatat selagi menu masih ada di DOM. */
const menuTriggers = new WeakMap<Element, string>()

/** Tombol menu yang terbuka atau baru saja tertutup. */
let menuTriggerId: string | null = null
const MENU_CLOSED_MS = 250

/** `ref` untuk isi menu. */
export function trackMenu(menu: HTMLElement | null) {
  const id = menu?.getAttribute('aria-labelledby')
  if (!id) return
  menuTriggerId = id
  return () => {
    setTimeout(() => {
      if (menuTriggerId === id) menuTriggerId = null
    }, MENU_CLOSED_MS)
  }
}

export function OpenerProbe({ remember }: { remember: (element: Element | null) => void }) {
  // Dibaca saat render pertama: setelah commit, fokus sudah pindah ke dalam dialog.
  const [opener] = useState(() => {
    const active = document.activeElement
    const triggerId = active?.closest('[role="menu"]')?.getAttribute('aria-labelledby')
    if (active && triggerId) menuTriggers.set(active, triggerId)
    // Dialog yang tiba saat menunya baru tertutup, sebelum Radix mengembalikan fokus ke tombolnya.
    if (active === document.body && menuTriggerId) return document.getElementById(menuTriggerId)
    return active
  })
  useLayoutEffect(() => remember(opener), [opener, remember])
  return null
}
