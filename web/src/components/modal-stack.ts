const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])'

/** Modal yang terbuka, paling atas di akhir. Aplikasi (#root) dan modal di bawahnya dibuat inert. */
const stack: HTMLElement[] = []

function sync(): void {
  document.getElementById('root')?.toggleAttribute('inert', stack.length > 0)
  stack.forEach((layer, index) => layer.toggleAttribute('inert', index < stack.length - 1))
  document.documentElement.style.overflow = stack.length > 0 ? 'hidden' : ''
}

export function pushModal(layer: HTMLElement): () => void {
  stack.push(layer)
  sync()
  return () => {
    stack.splice(stack.indexOf(layer), 1)
    sync()
  }
}

export function focusableIn(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => !element.closest('[inert], [hidden]') && isRendered(element),
  )
}

function isRendered(element: HTMLElement): boolean {
  // jsdom tidak punya layout maupun checkVisibility; anggap terlihat.
  return typeof element.checkVisibility !== 'function' || element.checkVisibility()
}

/** Fokus kembali ke pemicu; bila sudah hilang (mis. baris terhapus), ke konten utama. */
export function restoreFocus(target: Element | null): void {
  if (target instanceof HTMLElement && target.isConnected && target !== document.body) {
    target.focus()
    if (document.activeElement === target) return
  }
  document.getElementById('main')?.focus()
}
