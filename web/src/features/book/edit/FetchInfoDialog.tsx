import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { useId, useState, type SubmitEvent } from 'react'
import { errorMessage } from '@/api/errors'
import type { components } from '@/api/schema'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { TextField } from '@/components/TextField'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { languageName } from '../language'
import { enrichQuery } from '../queries'
import type { BookValues, FieldName } from './book-form'

type Candidate = components['schemas']['EnrichCandidate']
type Search = components['schemas']['EnrichResponse']['query']

const SOURCE = { open_library: 'Open Library', google_books: 'Google Books' }

/** Mencari data buku di internet. Hanya isian yang dicentang yang masuk ke formulir. */
export default function FetchInfoDialog({
  bookId,
  values,
  open,
  onClose,
  onApply,
}: {
  bookId: number
  values: BookValues
  open: boolean
  onClose: () => void
  onApply: (change: Partial<BookValues>) => void
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="sm:max-w-xl"
        // Isiannya sudah terisi; di ponsel, papan ketik akan menutupi hasilnya.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement).focus()
        }}
      >
        <Content bookId={bookId} values={values} onClose={onClose} onApply={onApply} />
      </DialogContent>
    </Dialog>
  )
}

function Content({
  bookId,
  values,
  onClose,
  onApply,
}: {
  bookId: number
  values: BookValues
  onClose: () => void
  onApply: (change: Partial<BookValues>) => void
}) {
  // Dari isian saat dialog dibuka, juga yang belum disimpan. ISBN menang atas judul dan penulis.
  // Penulis kosong tetap dikirim: tanpa itu server memakai penulis buku yang tersimpan.
  const [search, setSearch] = useState<{ isbn?: string; title?: string; author: string }>(() => ({
    isbn: values.isbn.trim() || undefined,
    title: values.title.trim() || undefined,
    author: values.authors[0] ?? '',
  }))
  const [chosen, setChosen] = useState<Candidate | null>(null)
  const query = useQuery(enrichQuery(bookId, search))

  if (chosen) {
    return (
      <Compare
        candidate={chosen}
        values={values}
        onBack={() => setChosen(null)}
        onApply={(change) => {
          onApply(change)
          onClose()
        }}
      />
    )
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const title = String(data.get('title')).trim()
    const author = String(data.get('author')).trim()
    // Tanpa ISBN, supaya yang dicari benar-benar judul dan penulis ini.
    if (title) setSearch({ title, author })
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Cari info buku</DialogTitle>
        <DialogDescription>
          Pilih buku yang sama persis, lalu pilih isian yang ingin dipakai.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <form
          onSubmit={submit}
          onKeyDown={(event) => {
            // Tombol yang sedang memuat menolak Enter; pencarian baru boleh menggantikannya.
            if (event.key !== 'Enter' || !query.isFetching || event.nativeEvent.isComposing) return
            if (!(event.target instanceof HTMLInputElement)) return
            event.preventDefault()
            event.currentTarget.requestSubmit()
          }}
          className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]"
        >
          <TextField label="Judul" name="title" maxLength={500} defaultValue={search.title} />
          <TextField label="Penulis" name="author" maxLength={200} defaultValue={search.author} />
          <Button type="submit" variant="secondary" loading={query.isFetching}>
            Cari
          </Button>
        </form>
        <div aria-live="polite" className="mt-5">
          {query.data && !query.isFetching ? (
            <Candidates
              search={query.data.query}
              candidates={query.data.candidates}
              onChoose={setChosen}
            />
          ) : query.error && !query.isFetching ? (
            <div className="text-sm">
              <p role="alert">Pencarian gagal. {errorMessage(query.error)}</p>
              <Button
                variant="secondary"
                className="mt-3 rounded-full"
                onClick={() => void query.refetch()}
              >
                Coba lagi
              </Button>
            </div>
          ) : (
            <SkeletonGroup label="Mencari…" className="divide-y">
              {[0, 1, 2].map((index) => (
                <div key={index} className="py-3.5">
                  <Skeleton className="h-4 w-3/5" />
                  <Skeleton className="mt-2 h-3 w-2/5" />
                </div>
              ))}
            </SkeletonGroup>
          )}
        </div>
      </DialogBody>
    </>
  )
}

function searchText({ isbn, title, author }: Search) {
  if (isbn) return `ISBN ${isbn}`
  return [title && `judul “${title}”`, author && `penulis “${author}”`]
    .filter(Boolean)
    .join(' dan ')
}

function Candidates({
  search,
  candidates,
  onChoose,
}: {
  search: Search
  candidates: Candidate[]
  onChoose: (candidate: Candidate) => void
}) {
  if (candidates.length === 0) {
    return (
      <p className="text-sm break-words text-muted-foreground">
        Tidak ada hasil untuk {searchText(search)}. Coba judul yang lebih pendek, atau kosongkan
        penulisnya.
      </p>
    )
  }
  return (
    <>
      <p className="text-sm break-words text-muted-foreground">Hasil untuk {searchText(search)}</p>
      <ul aria-label="Hasil pencarian" className="mt-1 divide-y">
        {candidates.map((candidate) => (
          <li key={`${candidate.source}:${candidate.source_id}`}>
            <button
              type="button"
              onClick={() => onChoose(candidate)}
              className="group flex min-h-16 w-full items-center gap-3 rounded-md py-3 text-left text-sm"
            >
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 font-semibold break-words group-hover:underline">
                  {candidate.title ?? 'Tanpa judul'}
                </span>
                <span className="mt-0.5 block break-words">
                  {candidate.authors.join(', ') || 'Penulis tidak tercantum'} ·{' '}
                  {candidate.published_year ?? 'tahun tidak tercantum'}
                </span>
                <span className="block break-words text-muted-foreground">
                  {[
                    candidate.publisher,
                    candidate.language && languageName(candidate.language),
                    SOURCE[candidate.source],
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

const LABELS: Partial<Record<FieldName, string>> = {
  title: 'Judul',
  authors: 'Penulis',
  publisher: 'Penerbit',
  published_year: 'Tahun terbit',
  language: 'Bahasa',
  isbn: 'ISBN',
  description: 'Deskripsi',
  tags: 'Tag',
}

const TAGS_MAX = 30

function moreTags(now: string[], suggested: string[]): string[] {
  const known = new Set(now.map((tag) => tag.toLowerCase()))
  const added = suggested.filter((tag) => !known.has(tag.toLowerCase()))
  return added.length > 0 ? [...now, ...added].slice(0, TAGS_MAX) : []
}

/** Yang tidak dimiliki sumbernya dilewati, jadi tidak pernah mengosongkan isian. */
function usable(candidate: Candidate, values: BookValues): Partial<BookValues> {
  const all = {
    title: candidate.title ?? '',
    authors: candidate.authors,
    publisher: candidate.publisher ?? '',
    published_year: candidate.published_year === null ? '' : String(candidate.published_year),
    language: candidate.language ?? '',
    isbn: candidate.isbn ?? '',
    description: candidate.description ?? '',
    // Menambah, bukan mengganti: tag juga cara pemilik mengelompokkan bukunya sendiri.
    tags: moreTags(values.tags, candidate.tags),
  }
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value.length > 0))
}

function text(name: FieldName, value: string | string[]): string {
  if (name === 'language') return languageName(String(value)) ?? ''
  return typeof value === 'string' ? value.trim() : value.join(', ')
}

function Compare({
  candidate,
  values,
  onBack,
  onApply,
}: {
  candidate: Candidate
  values: BookValues
  onBack: () => void
  onApply: (change: Partial<BookValues>) => void
}) {
  const id = useId()
  const offered = usable(candidate, values)
  const rows = (Object.keys(offered) as Exclude<FieldName, 'is_private'>[])
    .map((name) => ({ name, now: text(name, values[name]), next: text(name, offered[name]!) }))
    .filter(({ now, next }) => next !== '' && now !== next)
  // Yang masih kosong langsung dicentang; yang akan menimpa harus dipilih sendiri.
  const [picked, setPicked] = useState(() =>
    rows.filter(({ now }) => now === '').map(({ name }) => name),
  )
  return (
    <>
      <DialogHeader>
        <DialogTitle>Pilih isian yang dipakai</DialogTitle>
        <DialogDescription>
          Dari {SOURCE[candidate.source]}. Belum tersimpan sampai Anda menekan Simpan di formulir.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        {rows.length === 0 ? (
          <p className="text-sm">Semua info dari buku ini sudah sama dengan isian Anda.</p>
        ) : (
          <ul className="divide-y">
            {rows.map(({ name, now, next }) => (
              <li key={name}>
                <label className="flex cursor-pointer gap-3 py-3.5 text-sm">
                  <Checkbox
                    className="mt-0.5"
                    aria-labelledby={`${id}-${name}`}
                    aria-describedby={`${id}-${name}-now`}
                    checked={picked.includes(name)}
                    onCheckedChange={(on) =>
                      setPicked((old) =>
                        on ? [...old, name] : old.filter((other) => other !== name),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span id={`${id}-${name}`}>
                      <span className="block text-muted-foreground">{LABELS[name]}</span>
                      <span className="line-clamp-5 font-medium break-words">{next}</span>
                    </span>
                    <span
                      id={`${id}-${name}-now`}
                      className="mt-1 line-clamp-2 break-words text-muted-foreground"
                    >
                      {now
                        ? `${name === 'tags' ? 'Sekarang' : 'Mengganti'}: ${now}`
                        : 'Sekarang kosong'}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onBack} autoFocus>
          Kembali ke hasil
        </Button>
        {rows.length > 0 && (
          <Button
            disabled={picked.length === 0}
            onClick={() => onApply(Object.fromEntries(picked.map((name) => [name, offered[name]])))}
          >
            {picked.length > 0 ? `Pakai ${picked.length} isian` : 'Pakai isian'}
          </Button>
        )}
      </DialogFooter>
    </>
  )
}
