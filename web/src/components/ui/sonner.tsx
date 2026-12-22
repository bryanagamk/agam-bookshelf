import * as React from "react"
import { CircleAlertIcon, CircleCheckIcon, InfoIcon } from "lucide-react"
import { toast, Toaster as Sonner } from "sonner"

import { connectToaster } from "@/components/toast"

/** Jangan dipakai langsung: pasang `@/components/Toaster`, panggil `@/components/toast`. */
function Toaster() {
  // Efek anak berjalan lebih dulu, jadi sonner sudah mendengarkan saat antreannya dilepas.
  React.useEffect(() => connectToaster(toast), [])
  return (
    <Sonner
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
