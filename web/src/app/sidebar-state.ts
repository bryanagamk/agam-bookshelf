import { useCallback, useState } from 'react'
import { useMediaQuery } from '@/lib/use-media-query'

const STORAGE_KEY = 'agam.sidebar'

function readStored(): boolean | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return value === 'open' ? true : value === 'closed' ? false : null
  } catch {
    return null
  }
}

/** Pilihan pengguna diingat; sebelum memilih, sidebar menciut menjadi ikon di bawah 1024px. */
export function useSidebarState(): [open: boolean, setOpen: (open: boolean) => void] {
  const roomy = useMediaQuery('(width >= 64rem)')
  const [chosen, setChosen] = useState(readStored)
  const setOpen = useCallback((open: boolean) => {
    setChosen(open)
    try {
      localStorage.setItem(STORAGE_KEY, open ? 'open' : 'closed')
    } catch {
      // Penyimpanan diblokir: pilihan tetap berlaku sampai halaman ditutup.
    }
  }, [])
  return [chosen ?? roomy, setOpen]
}
