import { createContext, useContext } from 'react'
import { useMediaQuery } from '@/lib/use-media-query'

/** Where a control sits; see `ReaderAction`. */
export type ReaderPlace = 'floating' | 'dock' | 'bar'

export const ReaderPlaceContext = createContext<ReaderPlace>('bar')
export const useReaderPlace = () => useContext(ReaderPlaceContext)

/** The side panels that are open, each with what closes it. */
export const OpenPanelsContext = createContext<Set<() => void>>(new Set())

/** Next to two panels there would be hardly any page left. */
export const useOnlyOnePanelFits = () => useMediaQuery('(width < 72rem)')

/** Phones, also on their side: controls float over the page and get out of the way. */
export function useIsCompactReader(): boolean {
  return useMediaQuery('(width < 48rem), ((height < 30rem) and (pointer: coarse))')
}
