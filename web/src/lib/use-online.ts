import { onlineManager } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

const subscribe = (notify: () => void) => onlineManager.subscribe(notify)

/** Menurut browser. `true` tidak menjamin server terjangkau; `false` hampir selalu benar. */
export const useOnline = () => useSyncExternalStore(subscribe, () => onlineManager.isOnline())
