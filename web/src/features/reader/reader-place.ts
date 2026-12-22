import { createContext, useContext } from 'react'
import { useMediaQuery } from '@/lib/use-media-query'

/** Where a control sits; see `ReaderAction`. */
export type ReaderPlace = 'floating' | 'dock' | 'bar'

export const ReaderPlaceContext = createContext<ReaderPlace>('bar')
export const useReaderPlace = () => useContext(ReaderPlaceContext)

/** Phones, also on their side: controls float over the page and get out of the way. */
export function useIsCompactReader(): boolean {
  return useMediaQuery('(width < 48rem), ((height < 30rem) and (pointer: coarse))')
}
