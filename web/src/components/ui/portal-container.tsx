import * as React from "react"

/**
 * Tempat lapisan mengambang (menu, popover, dialog, sheet, tooltip) dipasang. Bawaannya <body>.
 * Reader mengisinya dengan elemennya sendiri supaya lapisan itu ikut tema Light/Sepia/Dark.
 */
const PortalContainerContext = React.createContext<HTMLElement | null>(null)

export const PortalContainerProvider = PortalContainerContext.Provider

/** Untuk `container` milik Portal Radix: `undefined` berarti <body>. */
export function usePortalContainer(): HTMLElement | undefined {
  return React.useContext(PortalContainerContext) ?? undefined
}
