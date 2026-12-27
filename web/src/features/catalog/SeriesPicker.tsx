import type { RefObject } from 'react'
import { OptionsSurface } from '@/components/OptionsSurface'
import { FilterValues } from './FilterValues'

/** Semua seri, dengan kolom cari. Satu saja yang bisa dipilih, jadi langsung ditutup. */
export default function SeriesPicker({
  chosen,
  onSelect,
  onClose,
  ...surface
}: {
  chosen?: string
  onSelect: (series: string | undefined) => void
  open: boolean
  onClose: () => void
  trigger: RefObject<HTMLButtonElement | null>
}) {
  return (
    <OptionsSurface title="Semua seri" startsWithField onClose={onClose} {...surface}>
      <FilterValues
        name="series"
        selected={chosen ? [chosen] : []}
        onSelect={([series]) => {
          onSelect(series)
          onClose()
        }}
      />
    </OptionsSurface>
  )
}
