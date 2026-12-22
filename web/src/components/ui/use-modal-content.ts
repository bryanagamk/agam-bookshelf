import type { Dialog } from "radix-ui"
import type { ComponentProps } from "react"
import { useReturnFocus } from "@/lib/return-focus"

type Handlers = Pick<
  ComponentProps<typeof Dialog.Content>,
  | "onEscapeKeyDown"
  | "onInteractOutside"
  | "onOpenAutoFocus"
  | "onCloseAutoFocus"
>

/** Perilaku bersama Dialog dan Sheet di atas bawaan Radix. */
export function useModalContent({
  dismissible,
  ...own
}: Handlers & { dismissible: boolean }): Required<Handlers> & {
  remember: (element: Element | null) => void
} {
  const { remember, restore } = useReturnFocus()
  return {
    remember,
    onEscapeKeyDown: (event) => {
      own.onEscapeKeyDown?.(event)
      // Escape saat menyusun karakter (IME) hanya membatalkan susunannya.
      if (!dismissible || event.isComposing) event.preventDefault()
    },
    onInteractOutside: (event) => {
      own.onInteractOutside?.(event)
      // Menutup notifikasi bukan alasan untuk ikut menutup dialog di bawahnya.
      const onToast =
        event.target instanceof Element &&
        event.target.closest("[data-sonner-toaster]")
      if (!dismissible || onToast) event.preventDefault()
    },
    onOpenAutoFocus: (event) => {
      own.onOpenAutoFocus?.(event)
      if (event.defaultPrevented) return
      const content = event.currentTarget as HTMLElement
      const target = content.querySelector<HTMLElement>("[data-autofocus]")
      if (!target) return
      event.preventDefault()
      target.focus()
    },
    onCloseAutoFocus: (event) => {
      own.onCloseAutoFocus?.(event)
      restore(event)
    },
  }
}
