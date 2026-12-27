import { useQueryClient } from '@tanstack/react-query'
import { Plus, Upload } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { PageHeader } from '@/components/PageHeader'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { useCurrentUser } from '@/features/auth/current-user'
import { AccessField } from '@/features/book/AccessField'
import { openQueue, setQueueWatched } from './upload/open-queue'
import { UploadRow } from './upload/UploadRow'
import type { UploadItem } from './upload/upload-queue'
import { UploadSummary } from './upload/UploadSummary'
import { useFileDrop } from './upload/use-file-drop'

const LONG_LIST = 10

/** Di antrean panjang yang gagal tampil lebih dulu, karena hanya itu yang perlu ditindaklanjuti. */
function inListOrder(items: readonly UploadItem[]): readonly UploadItem[] {
  if (items.length <= LONG_LIST) return items
  return [...items.filter((item) => item.hasFailed), ...items.filter((item) => !item.hasFailed)]
}

export function Component() {
  const client = useQueryClient()
  const { data: user } = useCurrentUser()
  // `RequireUser` memasang ulang halaman ini bila usernya berganti.
  const [queue] = useState(() => openQueue(client, user!.id))
  const snapshot = useSyncExternalStore(queue.subscribe, queue.getSnapshot)
  // Meneruskan pilihan terakhir, supaya sisa berkas yang privat tidak terunggah untuk semua orang.
  const [isPrivate, setIsPrivate] = useState(() => snapshot.items.at(-1)?.isPrivate ?? false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setQueueWatched(true)
    return () => setQueueWatched(false)
  }, [])

  function add(files: File[]) {
    const skipped = queue.add(files, isPrivate)
    if (skipped > 0) toast.info(`${skipped} berkas sudah ada di daftar, jadi dilewati.`)
  }
  const dragging = useFileDrop(add)
  const choose = () => input.current?.click()
  const empty = snapshot.items.length === 0

  return (
    <>
      <PageHeader
        title="Unggah buku"
        actions={
          !empty && (
            <Button className="rounded-full" onClick={choose}>
              <Plus aria-hidden />
              Tambah PDF
            </Button>
          )
        }
      />
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".pdf,application/pdf"
        aria-label="Pilih PDF"
        onChange={({ target }) => {
          add([...(target.files ?? [])])
          // Berkas yang sama harus bisa dipilih lagi.
          target.value = ''
        }}
      />
      <AccessField isPrivate={isPrivate} onChange={setIsPrivate} className="mb-6 max-w-2xl">
        Berlaku untuk PDF yang Anda pilih setelah ini. Bisa diubah kapan saja di halaman edit buku.
      </AccessField>
      {empty ? (
        <Empty className="rounded-3xl bg-secondary py-14 md:py-24">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Upload aria-hidden />
            </EmptyMedia>
            <EmptyTitle>
              <h2>Pilih satu PDF atau banyak sekaligus</h2>
            </EmptyTitle>
            <EmptyDescription>
              Judul, penulis, dan sampulnya diambil dari PDF.
              <span className="hidden dense:inline"> Bisa juga diseret ke halaman ini.</span>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="lg" className="rounded-full" onClick={choose}>
              Pilih PDF
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <UploadSummary snapshot={snapshot} queue={queue} />
          <ul aria-label="Daftar unggahan" className="divide-y">
            {inListOrder(snapshot.items).map((item) => (
              <UploadRow key={item.id} item={item} queue={queue} />
            ))}
          </ul>
        </>
      )}
      {dragging && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-3 z-50 grid place-items-center rounded-3xl bg-primary-soft/95 text-primary-soft-foreground ring-2 ring-primary"
        >
          <p className="flex items-center gap-3 text-xl font-bold">
            <Upload className="size-6" />
            {isPrivate ? 'Lepaskan untuk mengunggah secara privat' : 'Lepaskan untuk mengunggah'}
          </p>
        </div>
      )}
    </>
  )
}
