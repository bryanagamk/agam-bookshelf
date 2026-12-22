import { Construction } from 'lucide-react'
import { PageHeader } from './PageHeader'

/** Isi sementara halaman Wave 2. Hapus komponen ini setelah halaman terakhir dibangun. */
export function PagePlaceholder({
  title,
  description,
  ticket,
}: {
  title: string
  description: string
  ticket: string
}) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-control px-4 py-16 text-center text-muted">
        <Construction aria-hidden className="size-8" />
        <p>
          Halaman ini sedang dibangun (<span className="whitespace-nowrap">{ticket}</span>).
        </p>
      </div>
    </>
  )
}
