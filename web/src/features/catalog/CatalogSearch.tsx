import { useEffect, useEffectEvent, useState } from 'react'
import { SearchField } from '@/components/SearchField'
import { Q_MAX } from './catalog-params'

const DEBOUNCE_MS = 300

/** Yang diketik tampil seketika; `onChange` (URL dan request) menunggu jeda mengetik. */
export function CatalogSearch({
  value,
  onChange,
  className,
  label = 'Cari buku',
  placeholder = 'Cari judul, penulis, tag…',
}: {
  value: string
  onChange: (value: string) => void
  className?: string
  label?: string
  placeholder?: string
}) {
  const [draft, setDraft] = useState(value)
  const [sent, setSent] = useState(value)
  const [seen, setSeen] = useState(value)
  // URL berubah bukan karena ketikan di sini (tombol kembali, "Tampilkan semua buku").
  if (value !== seen) {
    setSeen(value)
    if (value !== sent) {
      setDraft(value)
      setSent(value)
    }
  }

  const next = draft.trim()
  function send() {
    if (next === sent) return
    setSent(next)
    onChange(next)
  }
  const sendLater = useEffectEvent(send)
  useEffect(() => {
    const timer = setTimeout(sendLater, DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [next])

  return (
    <form
      role="search"
      className={className}
      onSubmit={(event) => {
        event.preventDefault()
        send()
        // Menutup keyboard ponsel supaya hasilnya terlihat.
        if (window.matchMedia('(pointer: coarse)').matches)
          event.currentTarget.querySelector('input')?.blur()
      }}
    >
      <SearchField
        label={label}
        placeholder={placeholder}
        maxLength={Q_MAX}
        value={draft}
        onChange={setDraft}
      />
    </form>
  )
}
