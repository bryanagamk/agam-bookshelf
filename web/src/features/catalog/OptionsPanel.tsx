import type { RefObject } from 'react'
import { Choices, OptionsSurface } from '@/components/OptionsSurface'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  FILTER_LABELS,
  usualSort,
  valuesOf,
  withValues,
  type BookSort,
  type CatalogParams,
  type FilterName,
  type NameFilter,
} from './catalog-params'
import type { CatalogView } from './catalog-view'
import { FilterValues } from './FilterValues'
import { RatingValues } from './RatingValues'

export interface CatalogOptionsProps {
  /** Yang bisa dipilih di sini, minimal satu nama. */
  filters: readonly FilterName[]
  params: CatalogParams
  onChange: (change: Partial<CatalogParams>) => void
  view: CatalogView
  onView: (view: CatalogView) => void
}

interface OptionsPanelProps extends CatalogOptionsProps {
  title: string
  open: boolean
  onClose: () => void
  trigger: RefObject<HTMLButtonElement | null>
}

export default function OptionsPanel(props: OptionsPanelProps) {
  const { title, open, onClose, trigger, ...fields } = props
  return (
    <OptionsSurface title={title} open={open} onClose={onClose} trigger={trigger}>
      <OptionFields {...fields} />
    </OptionsSurface>
  )
}

const VIEWS: { value: CatalogView; label: string }[] = [
  { value: 'grid', label: 'Sampul' },
  { value: 'list', label: 'Daftar' },
]
const SORTS: { value: BookSort; label: string }[] = [
  { value: 'newest', label: 'Terbaru' },
  { value: 'title', label: 'Judul A–Z' },
  { value: 'last_read', label: 'Terakhir dibaca' },
  { value: 'series', label: 'Nomor seri' },
]

function OptionFields({ filters, params, onChange, view, onView }: CatalogOptionsProps) {
  const usual = usualSort(params)
  const names = filters.filter((name): name is NameFilter => name !== 'min_rating')
  const values = (name: NameFilter) => (
    <FilterValues
      name={name}
      selected={valuesOf(params, name)}
      onSelect={(next) => onChange(withValues(name, next))}
    />
  )
  return (
    <div className="grid gap-6">
      <Choices label="Tampilan" options={VIEWS} value={view} onChange={onView} />
      <Choices
        label="Urutkan"
        options={params.q ? [{ value: 'relevance', label: 'Paling cocok' }, ...SORTS] : SORTS}
        value={params.sort ?? usual}
        // Urutan bawaan tidak ditulis di URL, jadi ikut berubah saat mencari atau membuka satu seri.
        onChange={(sort) => onChange({ sort: sort === usual ? undefined : sort })}
      />
      {filters.includes('min_rating') && (
        <div>
          <h3 className="mb-1 text-sm font-semibold">{FILTER_LABELS.min_rating}</h3>
          <RatingValues
            selected={params.min_rating}
            onSelect={(min_rating) => onChange({ min_rating })}
            className="grid grid-cols-2"
          />
        </div>
      )}
      <div>
        <h3 className="mb-2.5 text-sm font-semibold">
          {names.length > 1 ? 'Filter' : FILTER_LABELS[names[0]!]}
        </h3>
        {names.length > 1 ? (
          <Tabs defaultValue={names.find((name) => params[name]) ?? names[0]}>
            <TabsList className="w-full" aria-label="Filter">
              {names.map((name) => (
                <TabsTrigger key={name} value={name} className="px-1.5">
                  {FILTER_LABELS[name]}
                  {params[name] && (
                    // Tidak mengambil lebar: kelima namanya hanya pas di ponsel 360px.
                    <span className="absolute top-1.5 right-1 size-1.5 rounded-full bg-primary">
                      <span className="sr-only">aktif</span>
                    </span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
            {names.map((name) => (
              <TabsContent key={name} value={name}>
                {values(name)}
              </TabsContent>
            ))}
          </Tabs>
        ) : (
          values(names[0]!)
        )}
      </div>
    </div>
  )
}
