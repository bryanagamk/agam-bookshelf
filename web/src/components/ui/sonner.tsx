import * as React from "react"
import { CircleAlertIcon, CircleCheckIcon, InfoIcon } from "lucide-react"
import { toast, Toaster as Sonner } from "sonner"

import { connectToaster } from "@/components/toast"
import { focusMain } from "@/lib/focus-main"

/** Lama tampil semula dari notifikasi yang sedang ditahan. */
const heldDurations = new Map<number | string, number | undefined>()

/** sonner berhenti menghitung hanya selama ditunjuk mouse; ini juga selama memegang fokus. */
function hold(isHeld: boolean) {
  for (const item of toast.getToasts()) {
    if ("dismiss" in item || heldDurations.has(item.id) === isHeld) continue
    const duration = isHeld ? Infinity : heldDurations.get(item.id)
    if (isHeld) heldDurations.set(item.id, item.duration)
    // Tanpa jenisnya, ikonnya hilang.
    const update = item.type === "error" ? toast.error : item.type === "info" ? toast.info : toast.success
    update(item.title, { ...item, duration })
  }
  if (!isHeld) heldDurations.clear()
}

/** Fokus keyboard di dalam notifikasi: waktunya ditahan, dan setelah ditutup fokus kembali. */
function useToastFocus(region: React.RefObject<HTMLElement | null>) {
  const [hasFocus, setHasFocus] = React.useState(false)
  React.useEffect(() => {
    let isInside = false
    let before: EventTarget | null = null
    const isIn = (target: EventTarget | null) =>
      target instanceof Node && region.current?.contains(target) === true
    const change = (next: boolean) => {
      if (next) hold(true)
      if (next === isInside) return
      isInside = next
      setHasFocus(next)
      if (!next) hold(false)
    }
    // Di document: elemen yang dihapus tidak selalu mengirim `focusout`.
    const onFocusIn = ({ target, relatedTarget }: FocusEvent) => {
      if (isIn(target) && !isInside) before = relatedTarget
      change(isIn(target))
    }
    const onFocusOut = ({ target, relatedTarget }: FocusEvent) => {
      // Berpindah jendela juga mengirimnya, padahal tombolnya tetap memegang fokus.
      if (isIn(target) && !isIn(relatedTarget) && !isIn(document.activeElement)) change(false)
    }
    const onClick = ({ target }: MouseEvent) => {
      // Hanya ada tombol tutup, yang sebentar lagi hilang.
      if (!isIn(target) || !(target as Element).closest("button")) return
      if (!isIn(document.activeElement)) return
      const opener = before
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true })
      if (isIn(document.activeElement) || document.activeElement === document.body) focusMain()
    }
    document.addEventListener("focusin", onFocusIn)
    document.addEventListener("focusout", onFocusOut)
    document.addEventListener("click", onClick)
    return () => {
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("focusout", onFocusOut)
      document.removeEventListener("click", onClick)
    }
  }, [region])
  return hasFocus
}

/** Jangan dipakai langsung: pasang `@/components/Toaster`, panggil `@/components/toast`. */
function Toaster() {
  // Efek anak berjalan lebih dulu, jadi sonner sudah mendengarkan saat antreannya dilepas.
  React.useEffect(() => connectToaster(toast), [])
  const region = React.useRef<HTMLElement>(null)
  const hasFocus = useToastFocus(region)
  return (
    <Sonner
      ref={region}
      // Tombol di kartu yang tertumpuk tidak terlihat.
      expand={hasFocus}
      position="bottom-right"
      // Di ponsel: di atas bottom-nav.
      mobileOffset={{ bottom: "calc(5rem + env(safe-area-inset-bottom))" }}
      offset={24}
      visibleToasts={4}
      closeButton
      containerAriaLabel="Notifikasi"
      icons={{
        success: <CircleCheckIcon className="size-5 text-primary" />,
        info: <InfoIcon className="size-5 text-primary" />,
        error: <CircleAlertIcon className="size-5 text-destructive" />,
      }}
      toastOptions={{
        unstyled: true,
        closeButtonAriaLabel: "Tutup notifikasi",
        classNames: {
          toast:
            "pointer-events-auto flex min-h-13 w-full items-center gap-3 rounded-xl border bg-popover py-3 pr-13 pl-4 text-sm font-medium text-popover-foreground shadow-lg sm:w-(--width)",
          title: "leading-snug break-words",
          closeButton:
            "absolute top-1/2 right-1 grid size-11 -translate-y-1/2 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-accent-foreground [&_svg]:size-4",
        },
      }}
    />
  )
}

export { Toaster }
