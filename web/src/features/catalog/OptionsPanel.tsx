import type { RefObject } from 'react'
import { Choices, OptionsSurface } from '@/components/OptionsSurface'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FILTER_LABELS, FILTERS, type BookSort, type CatalogParams } from './catalog-params'
import type { CatalogView } from './catalog-view'
import { FilterValues } from './FilterValues'

export interface CatalogOptionsProps {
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
]

function OptionFields({ params, onChange, view, onView }: CatalogOptionsProps) {
  const usual: BookSort = params.q ? 'relevance' : 'newest'
  return (
    <div className="grid gap-6">
      <Choices label="Tampilan" options={VIEWS} value={view} onChange={onView} />
      <Choices
        label="Urutkan"
        options={params.q ? [{ value: 'relevance', label: 'Paling cocok' }, ...SORTS] : SORTS}
        value={params.sort ?? usual}
        // Urutan bawaan tidak ditulis di URL, jadi pencarian berikutnya mulai dari yang paling cocok.
        onChange={(sort) => onChange({ sort: sort === usual ? undefined : sort })}
      />
      <div>
        <h3 className="mb-2.5 text-sm font-semibold">Filter</h3>
        <Tabs defaultValue={FILTERS.find((name) => params[name]) ?? 'tag'}>
          <TabsList className="w-full" aria-label="Filter">
            {FILTERS.map((name) => (
              <TabsTrigger key={name} value={name}>
                {FILTER_LABELS[name]}
                {params[name] && (
                  <span className="size-1.5 rounded-full bg-primary">
                    <span className="sr-only">aktif</span>
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
          {FILTERS.map((name) => (
            <TabsContent key={name} value={name}>
              <FilterValues
                name={name}
                selected={params[name]}
                onSelect={(value) => onChange({ [name]: value })}
              />
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </div>
  )
}
