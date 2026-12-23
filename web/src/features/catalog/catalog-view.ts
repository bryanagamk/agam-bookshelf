import { useCallback, useState } from 'react'

export type CatalogView = 'grid' | 'list'
const STORAGE_KEY = 'agam.catalog-view'

function readStored(): CatalogView {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

/** Awalnya grid sampul; pilihan user diingat di perangkat ini (PRD D33). */
export function useCatalogView(): [CatalogView, (view: CatalogView) => void] {
  const [view, setView] = useState(readStored)
  const choose = useCallback((next: CatalogView) => {
    setView(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Penyimpanan diblokir: pilihan berlaku sampai halaman ditutup.
    }
  }, [])
  return [view, choose]
}
