import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FileText, TriangleAlert } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import { BookCover } from '@/components/BookCover'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { count, date, fileSize } from './format'
import { annotationsPath } from './params'
import {
  IMPORT_MAX_BYTES,
  importAnnotations,
  type ImportItem,
  type ImportReport,
} from './queries'

/** Kesalahan pada berkasnya sendiri, sebelum dikirim. */
class FileProblem extends Error {}

interface Chosen {
  name: string
  bytes: ArrayBuffer
  report: ImportReport
}

async function preview(file: File): Promise<Chosen> {
  if (file.size > IMPORT_MAX_BYTES)
    throw new FileProblem(
      `Berkas ini lebih besar dari ${fileSize(IMPORT_MAX_BYTES)}, batas untuk import.`,
    )
  if (file.size === 0) throw new FileProblem('Berkas ini kosong.')
  let bytes: ArrayBuffer
  try {
    // Sekali saja: yang diimpor harus persis sama dengan yang dipratinjau.
    bytes = await file.arrayBuffer()
  } catch {
    throw new FileProblem('Berkas ini tidak bisa dibaca. Pilih lagi.')
  }
  return { name: file.name, bytes, report: await importAnnotations(bytes, true) }
}

/** Pilih berkas → pratinjau → konfirmasi → hasil. Belum ada yang tersimpan sebelum konfirmasi. */
export default function ImportDialog({
  open,
  onClose,
  bookId,
}: {
  open: boolean
  onClose: () => void
  bookId?: number
}) {
  const client = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const check = useMutation({
    networkMode: 'always',
    mutationFn: preview,
    onSuccess: setChosen,
  })
  /** Klik ganda lebih cepat daripada tombol yang dimatikan. */
  const applying = useRef(false)
  const apply = useMutation({
    networkMode: 'always',
    mutationFn: (bytes: ArrayBuffer) => importAnnotations(bytes, false),
    // Juga bila gagal: jawabannya bisa hilang di jalan setelah semuanya tersimpan.
    onSettled: () => {
      applying.current = false
      void client.invalidateQueries({ queryKey: ['annotations'] })
      if (chosen) void client.invalidateQueries({ queryKey: ['books', chosen.report.book.id] })
    },
  })
  const report = apply.data ?? chosen?.report
  const done = apply.isSuccess

  const pick = (variant: 'default' | 'ghost', label: string) => (
    <Button
      variant={variant}
      className="rounded-full"
      loading={check.isPending}
      disabled={apply.isPending}
      onClick={() => input.current?.click()}
    >
      {label}
    </Button>
  )
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dismissible={!apply.isPending}>
        <DialogHeader>
          <DialogTitle>
            {done ? 'Import selesai' : report ? 'Pratinjau import' : 'Import anotasi'}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {done
              ? 'Hanya Anda yang bisa melihat anotasi hasil import.'
              : chosen
                ? `${chosen.name}. Belum ada yang disimpan.`
                : 'Berkas .md hasil Export dari akun mana pun, untuk buku yang sama di perpustakaan ini.'}
          </DialogDescription>
        </DialogHeader>
        <input
          ref={input}
          type="file"
          hidden
          aria-label="Berkas anotasi"
          // `text/plain`: tidak semua ponsel mengenali .md sebagai Markdown.
          accept=".md,.markdown,text/markdown,text/plain"
          onChange={({ currentTarget }) => {
            const file = currentTarget.files?.[0]
            // Berkas yang sama bisa dipilih lagi setelah diperbaiki.
            currentTarget.value = ''
            if (!file) return
            setChosen(null)
            apply.reset()
            check.mutate(file)
          }}
        />
        <DialogBody>
          <div role="status" className="sr-only">
            {check.isPending
              ? 'Memeriksa berkas…'
              : apply.isPending
                ? 'Mengimpor…'
                : report && outcome(report)}
          </div>
          {report ? (
            <Report report={report} otherBook={bookId !== undefined && report.book.id !== bookId} />
          ) : (
            !check.error && (
              <p className="flex gap-3 rounded-xl bg-secondary p-4 text-sm leading-relaxed">
                <FileText aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
                <span>
                  Isinya ditampilkan dulu sebelum disimpan. Yang sudah Anda punya dilewati, dan hasil
                  import bersifat pribadi. Paling besar {fileSize(IMPORT_MAX_BYTES)}.
                </span>
              </p>
            )
          )}
          {check.error && !check.isPending && (
            <Problem title="Berkas ini tidak bisa diimpor.">{problemText(check.error)}</Problem>
          )}
          {apply.error && (
            <Problem title="Import belum selesai.">
              {errorMessage(apply.error)}{' '}
              {apply.error instanceof ApiError &&
                apply.error.status === 0 &&
                'Bila sebagian sudah tersimpan, mengulanginya tidak membuat duplikat.'}
            </Problem>
          )}
        </DialogBody>
        <DialogFooter>
          {done && report ? (
            <>
              {isOnAnnotationsPage(report) && (
                <Button asChild variant="ghost" className="rounded-full">
                  <Link to={annotationsPath({ book: report.book.id })} onClick={onClose}>
                    Lihat anotasi buku ini
                  </Link>
                </Button>
              )}
              <Button className="rounded-full" onClick={onClose}>
                Selesai
              </Button>
            </>
          ) : chosen && report && report.summary.added > 0 ? (
            <>
              {pick('ghost', 'Pilih berkas lain')}
              <Button
                className="rounded-full"
                loading={apply.isPending}
                disabled={check.isPending}
                onClick={() => {
                  if (applying.current) return
                  applying.current = true
                  apply.mutate(chosen.bytes)
                }}
              >
                Import {count(report.summary.added)} anotasi
              </Button>
            </>
          ) : (
            pick('default', report || check.error ? 'Pilih berkas lain' : 'Pilih berkas .md')
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function problemText(error: Error): string {
  if (error instanceof FileProblem) return error.message
  if (error instanceof ApiError && error.code === 'sha_mismatch')
    return 'Bukunya tidak ada di perpustakaan ini, atau berkas PDF-nya berbeda dari yang dianotasi.'
  if (error instanceof ApiError && error.code === 'invalid_format') {
    const line = error.details?.line
    return typeof line === 'number' ? `${error.message} Periksa baris ${line}.` : error.message
  }
  return errorMessage(error)
}

function Problem({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="alert" className="flex gap-3 rounded-xl bg-destructive/10 p-4 text-sm">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        <p className="mt-0.5 leading-relaxed">{children}</p>
      </div>
    </div>
  )
}

/** Bookmark tidak tampil di halaman Anotasi. Daftar yang dipotong server tidak menyebut semuanya. */
const isOnAnnotationsPage = ({ items, summary }: ImportReport) =>
  items.length < summary.total ||
  items.some(({ kind, status }) => status !== 'failed' && kind !== 'bookmark')

function outcome({ dry_run, summary: { added, skipped, failed } }: ImportReport): string {
  return [
    `${count(added)} ${dry_run ? 'akan ditambahkan' : 'ditambahkan'}`,
    `${count(skipped)} sudah ada`,
    `${count(failed)} ${dry_run ? 'tidak bisa diimpor' : 'gagal'}`,
  ].join(', ')
}

function Report({ report, otherBook }: { report: ImportReport; otherBook: boolean }) {
  const { book, header, summary, dry_run, items } = report
  const from = [header.exported_by && `Diekspor oleh ${header.exported_by}`, date(header.exported_at)]
    .filter(Boolean)
    .join(', ')
  const numbers: [string, number][] = [
    [dry_run ? 'akan ditambahkan' : 'ditambahkan', summary.added],
    ['sudah ada, dilewati', summary.skipped],
    [dry_run ? 'tidak bisa diimpor' : 'gagal', summary.failed],
  ]
  return (
    <>
      <div className="flex items-center gap-4">
        <BookCover book={{ ...book, authors: [] }} className="w-12 shrink-0" />
        <div className="min-w-0">
          {otherBook && <p className="text-sm font-semibold text-primary">Untuk buku lain:</p>}
          <p className="line-clamp-2 font-semibold break-words">{book.title}</p>
          {from && <p className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">{from}</p>}
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-3 border-y py-3.5">
        {numbers.map(([label, value]) => (
          <div key={label} className="flex min-w-0 flex-col-reverse justify-end">
            <dt className="text-[0.8125rem] leading-snug text-muted-foreground">{label}</dt>
            <dd className="text-2xl font-bold tabular-nums">{count(value)}</dd>
          </div>
        ))}
      </dl>
      {summary.total === 0 && <p className="text-sm">Tidak ada anotasi di berkas ini.</p>}
      {summary.failed > 0 && (
        <section aria-labelledby="import-gagal">
          <h3 id="import-gagal" className="text-sm font-semibold">
            {dry_run ? 'Tidak bisa diimpor' : 'Gagal diimpor'}
          </h3>
          <Items items={items} status="failed" total={summary.failed} />
        </section>
      )}
      {dry_run && summary.added > 0 && (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-primary dense:min-h-9">
            Lihat yang akan ditambahkan
          </summary>
          <Items items={items} status="added" total={summary.added} />
        </details>
      )}
    </>
  )
}

/** Berkas terbesar punya puluhan ribu; sebanyak ini cukup untuk memeriksanya. */
const SHOWN = 100
const KINDS: Record<NonNullable<ImportItem['kind']>, string> = {
  highlight: 'Highlight',
  page_note: 'Catatan halaman',
  bookmark: 'Bookmark',
}

/** `total` dari ringkasan: server memotong daftar yang sangat panjang. */
function Items({
  items,
  status,
  total,
}: {
  items: ImportItem[]
  status: ImportItem['status']
  total: number
}) {
  const shown = items.filter((item) => item.status === status).slice(0, SHOWN)
  return (
    <>
      <ul className="mt-1 divide-y text-sm">
        {shown.map((item) => (
          <li key={item.line} className="py-2.5">
            <p className="flex justify-between gap-4 text-[0.8125rem] text-muted-foreground">
              <span>
                {item.kind ? KINDS[item.kind] : 'Tidak dikenal'}
                {item.page !== null && `, halaman ${item.page}`}
              </span>
              <span className="shrink-0 tabular-nums">baris {item.line}</span>
            </p>
            {item.reason && <p className="mt-0.5 font-medium wrap-anywhere">{item.reason}</p>}
            {item.preview && (
              <p className="mt-0.5 line-clamp-2 leading-relaxed wrap-anywhere">{item.preview}</p>
            )}
          </li>
        ))}
      </ul>
      {total > shown.length && (
        <p className="border-t py-2.5 text-sm text-muted-foreground">
          dan {count(total - shown.length)} lainnya
        </p>
      )}
    </>
  )
}
