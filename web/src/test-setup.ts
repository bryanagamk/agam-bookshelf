import 'fake-indexeddb/auto'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(cleanup)

// Halaman lazy bisa butuh beberapa detik di mesin sibuk. Test yang lulus tidak menjadi lebih lambat.
configure({ asyncUtilTimeout: 10_000 })

// API browser yang dipakai Radix dan sonner tetapi tidak ada di jsdom.
if (typeof window !== 'undefined') {
  window.matchMedia ??= (media: string) =>
    Object.assign(new EventTarget(), { matches: false, media }) as unknown as MediaQueryList
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  // Tidak pernah melaporkan apa pun; test yang membutuhkannya memasang penggantinya sendiri.
  window.IntersectionObserver ??= class {
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver
  const element = Element.prototype
  element.scrollIntoView ??= () => {}
  element.hasPointerCapture ??= () => false
  element.setPointerCapture ??= () => {}
  element.releasePointerCapture ??= () => {}
}
