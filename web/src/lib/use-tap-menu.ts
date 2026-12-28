import { useRef, useState, type PointerEvent } from 'react'

/**
 * Untuk `DropdownMenu` di dalam daftar. Radix membuka saat ditekan; dengan jari itu juga terjadi
 * ketika sekadar menggulir. Dengan ini menunya baru terbuka saat jarinya diangkat di tombolnya.
 */
export function useTapMenu(defaultOpen: boolean) {
  const [open, setOpen] = useState(defaultOpen)
  const touch = useRef(false)
  return {
    menu: { open, onOpenChange: setOpen },
    trigger: {
      onPointerDown: (event: PointerEvent) => {
        touch.current = event.pointerType !== 'mouse'
        if (touch.current) event.preventDefault()
      },
      onClick: () => {
        if (touch.current) setOpen(true)
        touch.current = false
      },
    },
  }
}
