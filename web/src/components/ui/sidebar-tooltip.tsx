import * as React from "react"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"

/** Nama menu saat sidebar menciut menjadi ikon. Dimuat terpisah oleh sidebar.tsx. */
function SidebarTooltip({
  label,
  hidden,
  children,
}: {
  label: string
  hidden: boolean
  children: React.ReactElement
}) {
  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side="right" align="center" hidden={hidden}>
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export { SidebarTooltip }
