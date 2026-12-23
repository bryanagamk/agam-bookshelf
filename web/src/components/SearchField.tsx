import { X } from 'lucide-react'
import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import { TextField } from './TextField'

/** Kolom cari yang menonjol: lebih tinggi, membulat, tanpa garis. */
export function SearchField({
  label,
  value,
  onChange,
  placeholder,
  maxLength,
  className,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  maxLength?: number
  className?: string
}) {
  const wrapper = useRef<HTMLDivElement>(null)
  return (
    <div ref={wrapper} className={className}>
      <TextField
        label={label}
        hideLabel
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        placeholder={placeholder}
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="[&_input]:h-12 [&_input]:rounded-full [&_input]:border-transparent [&_input]:bg-secondary [&_input]:pl-5 [&_input]:shadow-none [&_input::-webkit-search-cancel-button]:hidden"
        // Tombol hapus bawaan browser tidak ada di iPhone, dan terlalu kecil untuk jari.
        trailing={
          <Button
            variant="ghost"
            size="icon"
            className="mr-1 rounded-full"
            aria-label="Hapus pencarian"
            hidden={value === ''}
            onClick={() => {
              onChange('')
              wrapper.current?.querySelector('input')?.focus()
            }}
          >
            <X aria-hidden />
          </Button>
        }
      />
    </div>
  )
}
