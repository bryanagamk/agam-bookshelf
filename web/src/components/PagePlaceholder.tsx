import { Hourglass } from 'lucide-react'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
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
      <Empty className="min-h-[45dvh]">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Hourglass aria-hidden />
          </EmptyMedia>
          <EmptyTitle>Segera hadir</EmptyTitle>
          <EmptyDescription>
            Halaman ini sedang dibangun (<span className="whitespace-nowrap">{ticket}</span>).
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </>
  )
}
