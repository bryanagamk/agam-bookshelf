import { useInfiniteQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react'
import { TextField } from '@/components/TextField'
import { Button } from '@/components/ui/button'
import type { FilterName } from '@/features/catalog/catalog-params'
import { filterValuesQuery } from '@/features/catalog/queries'
import { cn } from '@/lib/utils'

const MAX_SUGGESTIONS = 6

interface SuggestInputProps extends Omit<ComponentProps<typeof TextField>, 'onChange'> {
  /** Sumber usulannya: nama yang sudah dipakai buku lain. */
  source: FilterName
  value: string
  onChange: (text: string) => void
  onPick: (name: string) => void
  /** Tidak diusulkan lagi. */
  exclude?: string[]
  /** Pilihan terakhir, untuk nama yang belum pernah dipakai. */
  offerNew?: boolean
}

/** Isian teks bebas dengan usulan (pola "combobox" ARIA dengan `aria-activedescendant`). */
function SuggestInput({
  source,
  value,
  onChange,
  onPick,
  exclude = [],
  offerNew = false,
  onKeyDown,
  onBlur,
  className,
  ...rest
}: SuggestInputProps) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const text = value.trim()
  const [q, setQ] = useState(text)
  useEffect(() => {
    const timer = setTimeout(() => setQ(text), 200)
    return () => clearTimeout(timer)
  }, [text])
  const query = useInfiniteQuery({ ...filterValuesQuery(source, q), enabled: open && q !== '' })
  const known = text === '' ? [] : (query.data?.pages[0]?.items ?? [])
  // Hasil sebelumnya tetap tampil selagi yang baru dimuat, jadi disaring lagi di sini.
  const names = known
    .map(({ name }) => name)
    .filter((name) => name.toLowerCase().startsWith(text.toLowerCase()) && !exclude.includes(name))
    .slice(0, MAX_SUGGESTIONS)
  const options = names
    .filter((name) => name !== value)
    .map((name) => ({ name, label: name }))
    .concat(
      offerNew && text && !names.includes(text) && !exclude.includes(text)
        ? [{ name: text, label: `Tambah “${text}”` }]
        : [],
    )
  const shown = open && options.length > 0
  const current = shown ? options[active] : undefined
  const activeOption = useRef<HTMLLIElement>(null)
  useEffect(() => {
    void activeOption.current?.scrollIntoView({ block: 'nearest' })
  }, [active])

  function pick(name: string) {
    onPick(name)
    setOpen(false)
    setActive(-1)
  }
  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    // Enter dan panah milik papan ketik yang sedang menyusun huruf.
    if (event.nativeEvent.isComposing) return
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step) {
      event.preventDefault()
      setOpen(true)
      if (options.length > 0)
        setActive((old) =>
          old < 0 && step < 0 ? options.length - 1 : (old + step + options.length) % options.length,
        )
    } else if (event.key === 'Escape' && shown) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setActive(-1)
    } else if (event.key === 'Enter' && current) {
      event.preventDefault()
      pick(current.name)
    } else onKeyDown?.(event)
  }

  return (
    <div className={cn('relative', className)}>
      <TextField
        {...rest}
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={shown ? `${id}-list` : undefined}
        aria-activedescendant={current && `${id}-${active}`}
        value={value}
        onChange={(event) => {
          onChange(event.target.value)
          setOpen(true)
          setActive(-1)
        }}
        onKeyDown={handleKey}
        onBlur={(event) => {
          setOpen(false)
          onBlur?.(event)
        }}
      />
      {shown && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label={rest.label}
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {options.map(({ name, label }, index) => (
            <li
              key={label}
              id={`${id}-${index}`}
              ref={index === active ? activeOption : undefined}
              role="option"
              aria-selected={index === active}
              // Fokus tetap di isian.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(name)}
              className="flex min-h-11 cursor-default items-center rounded-lg px-2.5 text-sm break-words hover:bg-accent aria-selected:bg-accent dense:min-h-8"
            >
              <span className="min-w-0">{label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Satu nama, mis. seri. */
export function NameField(props: Omit<SuggestInputProps, 'onPick'>) {
  return <SuggestInput {...props} onPick={props.onChange} />
}

/** Beberapa nama, mis. penulis. Enter menambah; teks yang tertinggal ikut ditambah. */
export function NamesField({
  label,
  itemLabel,
  source,
  names,
  onChange,
  draft,
  onDraft,
  error,
}: {
  label: string
  /** Satu isinya, mis. "penulis". */
  itemLabel: string
  source: FilterName
  names: string[]
  onChange: (names: string[]) => void
  /** Teks yang belum ditambahkan; juga belum tersimpan, jadi halamannya harus tahu. */
  draft: string
  onDraft: (text: string) => void
  error?: string
}) {
  const field = useRef<HTMLDivElement>(null)
  function add(name: string) {
    const clean = name.trim().replace(/\s+/g, ' ').normalize('NFC')
    onDraft('')
    if (clean && !names.includes(clean)) onChange([...names, clean])
  }
  return (
    <div ref={field}>
      <SuggestInput
        label={label}
        source={source}
        placeholder={`Tambah ${itemLabel}`}
        value={draft}
        onChange={onDraft}
        onPick={add}
        exclude={names}
        offerNew
        error={error}
        enterKeyHint="done"
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault() // tidak menyimpan formulirnya
          add(draft)
        }}
        onBlur={() => add(draft)}
      />
      {names.length > 0 && (
        <ul aria-label={`Daftar ${itemLabel}`} className="mt-2 flex flex-wrap gap-2">
          {names.map((name) => (
            <li key={name} className="max-w-full">
              <Button
                variant="secondary"
                className="h-auto min-h-11 max-w-full rounded-full py-1.5 pr-3 pl-4 dense:min-h-8 text-left whitespace-normal"
                aria-label={`Hapus ${itemLabel} ${name}`}
                onClick={() => {
                  onChange(names.filter((other) => other !== name))
                  field.current?.querySelector('input')?.focus()
                }}
              >
                <span className="min-w-0 font-normal break-words">{name}</span>
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
