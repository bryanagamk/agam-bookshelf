import { useMemo } from 'react'
import { useSearchParams } from 'react-router'
import { changeParams, readParams, writeParams, type CatalogParams } from './catalog-params'

type Change = (change: Partial<CatalogParams>, options?: { replace: boolean }) => void

/** Pencarian, filter, dan urutan disimpan di URL, jadi bisa dibagikan dan dibatalkan. */
export function useCatalogParams(onChange?: () => void): [CatalogParams, Change] {
  const [search, setSearch] = useSearchParams()
  const params = useMemo(() => readParams(search), [search])
  return [
    params,
    (next, options) => {
      onChange?.()
      setSearch((old) => writeParams(changeParams(readParams(old), next)), {
        ...options,
        preventScrollReset: true,
      })
    },
  ]
}
