import { useId, type RefObject } from 'react'
import { BottomSheet } from '@/components/BottomSheet'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsMobile } from '@/lib/use-media-query'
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

/** Sheet bawah di ponsel, popover di layar lebar. */
export default function OptionsPanel({
  title,
  open,
  onClose,
  trigger,
  ...fields
}: OptionsPanelProps) {
  const mobile = useIsMobile()
  if (mobile) {
    return (
      <BottomSheet expandable open={open} onClose={onClose} title={title}>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-6">
          <OptionFields {...fields} />
        </div>
      </BottomSheet>
    )
  }
  return (
    <Popover open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverAnchor virtualRef={trigger as RefObject<HTMLButtonElement>} />
      <PopoverContent
        align="end"
        collisionPadding={16}
        aria-label={title}
        className="max-h-(--radix-popover-content-available-height) w-96 overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
        }}
        onInteractOutside={(event) => {
          // Tombolnya sendiri yang menutup; kalau tidak, klik yang sama membukanya lagi.
          if (trigger.current?.contains(event.target as Node)) event.preventDefault()
        }}
      >
        <OptionFields {...fields} />
      </PopoverContent>
    </Popover>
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

function Choices<T extends string>(props: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const id = useId()
  return (
    <div>
      <h3 id={id} className="mb-2.5 text-sm font-semibold">
        {props.label}
      </h3>
      <ToggleGroup
        type="single"
        spacing={2}
        aria-labelledby={id}
        className="w-full flex-wrap"
        value={props.value}
        onValueChange={(next) => next && props.onChange(next as T)}
      >
        {props.options.map(({ value, label }) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className="rounded-full bg-secondary px-4 data-[state=on]:bg-foreground data-[state=on]:text-background"
          >
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}
