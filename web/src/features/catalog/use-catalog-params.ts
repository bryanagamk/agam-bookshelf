import { useContext, useMemo } from 'react'
import { UNSAFE_DataRouterContext, useSearchParams } from 'react-router'
import { changeParams, readParams, writeParams, type CatalogParams } from './catalog-params'

type Change = (change: Partial<CatalogParams>, options?: { replace: boolean }) => void

/** Pencarian, filter, dan urutan disimpan di URL, jadi bisa dibagikan dan dibatalkan. */
export function useCatalogParams(onChange?: () => void): [CatalogParams, Change] {
  const [search, setSearch] = useSearchParams()
  const router = useContext(UNSAFE_DataRouterContext)?.router
  const params = useMemo(() => readParams(search), [search])
  return [
    params,
    (next, options) => {
      onChange?.()
      // Dari router, bukan dari render terakhir: perubahan sesaat sebelumnya mungkin belum dirender,
      // dan akan hilang bila yang ini dihitung tanpanya. Ref tidak cukup: tombol kembali tidak mengisinya.
      const latest = router ? new URLSearchParams(router.state.location.search) : search
      setSearch(writeParams(changeParams(readParams(latest), next)), {
        ...options,
        preventScrollReset: true,
      })
    },
  ]
}
