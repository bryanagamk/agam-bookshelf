import { useQuery } from '@tanstack/react-query'
import { BookSearch, BookX, ChevronDown, ImageUp, ShieldAlert, Undo2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import { BackLink } from '@/components/BackLink'
import { BookCover } from '@/components/BookCover'
import { FormError } from '@/components/FormError'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { showLoadFailure } from '@/components/load-later'
import { LoadFailed } from '@/components/LoadFailed'
import { StatusMessage } from '@/components/StatusMessage'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { serverFieldErrors } from '@/features/auth/account-fields'
import { useCurrentUser } from '@/features/auth/current-user'
import { catalogPath } from '@/features/catalog/catalog-path'
import { cameFromApp } from '@/lib/came-from-app'
import { careful } from '@/lib/preload'
import { AccessField } from './AccessField'
import { bookPath } from './book'
import {
  addName,
  changesOf,
  check,
  toValues,
  type BookValues,
  type FieldErrors,
  type FieldName,
} from './edit/book-form'
import { CoverError, toCoverJpeg } from './edit/cover-image'
import { NameField, NamesField } from './edit/NameFields'
import { useLeaveWarning } from './edit/use-leave-warning'
import { languageOptions } from './language'
import { bookQuery, useSaveBook, type BookDetail } from './queries'

const loadFetchInfo = () => careful(() => import('./edit/FetchInfoDialog'))
type FetchInfoDialog = Awaited<ReturnType<typeof loadFetchInfo>>['default']

export function Component() {
  const { bookId = '' } = useParams()
  if (!/^[1-9]\d{0,14}$/.test(bookId)) return <NotFound />
  return <EditBook key={bookId} id={Number(bookId)} />
}

function EditBook({ id }: { id: number }) {
  // Isian dari cache bisa basi, dan menyimpannya akan membuang tag atau penulis dari admin lain.
  const query = useQuery({ ...bookQuery(id), refetchOnMount: 'always' })
  const { data: book, error, isFetching, refetch } = query
  const [isReady, setIsReady] = useState(false)
  // Sekali terpasang, formulirnya bertahan walau pemuatan ulang berikutnya gagal.
  if (!isReady && query.isSuccess && query.isFetchedAfterMount) setIsReady(true)
  if (error instanceof ApiError && error.status === 404) return <NotFound />
  if (!isReady && error) {
    return (
      <LoadFailed
        page
        title="Buku gagal dimuat"
        error={error}
        isFetching={isFetching}
        onRetry={() => void refetch()}
      />
    )
  }
  if (isReady && !book?.can_edit) {
    return (
      <StatusMessage
        icon={ShieldAlert}
        title="Buku ini bukan unggahan Anda"
        description="Kontributor hanya bisa mengelola buku yang diunggahnya sendiri."
      >
        <Button asChild className="rounded-full">
          <Link to={bookPath(id)}>Kembali ke buku</Link>
        </Button>
      </StatusMessage>
    )
  }
  return (
    <>
      <div className="mb-2 md:mb-4">
        <BackLink to={bookPath(id)}>{book?.title ?? 'Buku'}</BackLink>
      </div>
      {book && isReady ? <EditForm book={book} /> : <Loading />}
    </>
  )
}

/** Alasan server melanjutkan "Isian ini …", kecuali yang membahas isi daftar satu per satu. */
const sentence = (reason: string) =>
  reason.startsWith('setiap ') ? `S${reason.slice(1)}.` : `Isian ini ${reason}.`

interface NewCover {
  blob: Blob
  url: string
}

function EditForm({ book }: { book: BookDetail }) {
  const navigate = useNavigate()
  const { state } = useLocation()
  const isAdmin = useCurrentUser().data?.role === 'admin'
  // Dibandingkan dengan isi saat dibuka: data yang dimuat ulang tidak boleh mengganti ketikan.
  const [before, setBefore] = useState(() => toValues(book))
  const [values, setValues] = useState(before)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [drafts, setDrafts] = useState({ authors: '', tags: '' })
  const [cover, setCover] = useState<NewCover | null>(null)
  const [isReadingCover, setIsReadingCover] = useState(false)
  const [FetchInfo, setFetchInfo] = useState<FetchInfoDialog | null>(null)
  const [fetching, setFetching] = useState<'no' | 'loading' | 'open'>('no')
  /** Banyaknya isian yang baru saja diganti dari hasil pencarian. */
  const [applied, setApplied] = useState(0)
  const form = useRef<HTMLFormElement>(null)
  const save = useSaveBook(book.id, () => setCover(null))
  const hasDraft = Object.values(drafts).some((text) => text.trim() !== '')
  const isDirty =
    cover !== null ||
    isReadingCover ||
    hasDraft ||
    Object.keys(changesOf(before, values)).length > 0
  const warning = useLeaveWarning(isDirty)
  const latest = useRef({ values, hasDraft })
  useEffect(() => {
    latest.current = { values, hasDraft }
  })

  useEffect(() => {
    // Isian yang mendapat fokus, dan kursor saat mengetik, tidak berhenti di balik bilah Simpan.
    const { style } = document.documentElement
    style.scrollPaddingBlock = '5rem 10rem'
    return () => void (style.scrollPaddingBlock = '')
  }, [])
  useEffect(() => () => void (cover && URL.revokeObjectURL(cover.url)), [cover])
  useEffect(() => {
    // Isian salah yang pertama, menurut urutannya di layar.
    form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
  }, [errors])

  const set = <Name extends FieldName>(name: Name, value: BookValues[Name]) =>
    setValues((old) => ({ ...old, [name]: value }))
  const bind = (name: 'title' | 'publisher' | 'published_year' | 'isbn' | 'series_index') => ({
    name,
    value: values[name],
    error: errors[name],
    onChange: (event: { target: { value: string } }) => set(name, event.target.value),
  })
  const leave = () =>
    cameFromApp(state) ? navigate(-1) : navigate(bookPath(book.id), { replace: true })

  async function openFetchInfo() {
    if (!FetchInfo) {
      setFetching('loading')
      try {
        const { default: Dialog } = await loadFetchInfo()
        setFetchInfo(() => Dialog)
      } catch {
        setFetching('no')
        showLoadFailure(
          'Pencarian info buku gagal dibuka',
          'simpan perubahan Anda dan muat ulang halaman ini',
        )
        return
      }
    }
    setFetching('open')
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending || isReadingCover) return
    // Di Safari iOS, mengetuk Simpan tidak selalu memindahkan fokus dari kotak Penulis atau Tag.
    const sent = {
      ...values,
      authors: addName(values.authors, drafts.authors),
      tags: addName(values.tags, drafts.tags),
    }
    setValues(sent)
    setDrafts({ authors: '', tags: '' })
    const changes = changesOf(before, sent)
    const problems = check(sent, before)
    setErrors(problems)
    save.reset()
    if (Object.keys(problems).length > 0) return
    save.mutate(
      { cover: cover?.blob ?? null, changes },
      {
        onSuccess: () => {
          // Yang diketik selagi menyimpan belum ikut terkirim.
          const now = latest.current
          if (now.hasDraft || Object.keys(changesOf(sent, now.values)).length > 0) {
            setBefore(sent)
            toast.info('Tersimpan, kecuali isian yang baru saja Anda ubah.')
            return
          }
          warning.allow()
          if (cover || Object.keys(changes).length > 0) toast.success('Perubahan disimpan')
          void leave()
        },
        onError: (error) => {
          const refused = Object.entries(serverFieldErrors(error))
          setErrors(Object.fromEntries(refused.map(([name, text]) => [name, sentence(text)])))
        },
      },
    )
  }

  return (
    <>
      <PageHeader
        title="Edit buku"
        actions={
          <Button
            variant="secondary"
            className="rounded-full"
            loading={fetching === 'loading'}
            onClick={() => void openFetchInfo()}
          >
            <BookSearch aria-hidden />
            Cari info buku
          </Button>
        }
      />
      <p
        role="status"
        className="mb-6 rounded-lg bg-primary-soft px-3 py-2.5 text-sm font-medium empty:hidden"
      >
        {applied > 0 && `${applied} isian diganti dari hasil pencarian. Periksa, lalu simpan.`}
      </p>
      <form
        ref={form}
        noValidate
        onSubmit={submit}
        className="grid grid-cols-1 gap-x-12 gap-y-7 md:grid-cols-[11rem_minmax(0,1fr)]"
      >
        <CoverField
          book={book}
          cover={cover}
          onChange={setCover}
          isReading={isReadingCover}
          onReading={setIsReadingCover}
          disabled={save.isPending}
        />
        <div className="grid max-w-2xl min-w-0 grid-cols-1 gap-5">
          <TextField label="Judul" autoComplete="off" {...bind('title')} />
          <NamesField
            label="Penulis"
            itemLabel="penulis"
            source="author"
            names={values.authors}
            onChange={(names) => set('authors', names)}
            draft={drafts.authors}
            onDraft={(authors) => setDrafts((old) => ({ ...old, authors }))}
            error={errors.authors}
          />
          <div className="grid items-start gap-5 sm:grid-cols-[1fr_8rem]">
            <NameField
              label="Seri"
              source="series"
              value={values.series}
              onChange={(series) => set('series', series)}
              error={errors.series}
            />
            {/* Server hanya menerima nomor untuk buku yang punya seri. */}
            {values.series.trim() && (
              <TextField
                label="Nomor di seri"
                inputMode="decimal"
                autoComplete="off"
                {...bind('series_index')}
              />
            )}
          </div>
          <div className="grid items-start gap-5 sm:grid-cols-[1fr_8rem]">
            <TextField label="Penerbit" autoComplete="off" {...bind('publisher')} />
            <TextField
              label="Tahun terbit"
              inputMode="numeric"
              autoComplete="off"
              {...bind('published_year')}
            />
          </div>
          <div className="grid items-start gap-5 sm:grid-cols-2">
            <LanguageField
              value={values.language}
              original={before.language}
              error={errors.language}
              onChange={(language) => set('language', language)}
            />
            <TextField label="ISBN" inputMode="text" autoComplete="off" {...bind('isbn')} />
          </div>
          <NamesField
            label="Tag"
            itemLabel="tag"
            source="tag"
            names={values.tags}
            onChange={(names) => set('tags', names)}
            draft={drafts.tags}
            onDraft={(tags) => setDrafts((old) => ({ ...old, tags }))}
            error={errors.tags}
          />
          <DescriptionField
            value={values.description}
            error={errors.description}
            onChange={(description) => set('description', description)}
          />
          <AccessField
            isPrivate={values.is_private}
            onChange={(isPrivate) => set('is_private', isPrivate)}
            only={isAdmin ? 'Hanya pengunggah dan admin' : undefined}
            disabled={save.isPending}
          >
            {values.is_private !== before.is_private &&
              (values.is_private
                ? 'Setelah disimpan, buku ini langsung hilang dari katalog, pencarian, dan rak orang lain. Salinan offline mereka terhapus begitu tersambung ke internet. Progres baca, anotasi, dan ulasan mereka tidak dihapus: semuanya kembali bila buku ini dibuka lagi untuk semua pembaca.'
                : 'Setelah disimpan, semua pembaca langsung bisa menemukan dan membaca buku ini, juga ulasan dan anotasi publik di dalamnya.')}
          </AccessField>
          <FormError>
            {save.isError && Object.keys(errors).length === 0 && errorMessage(save.error)}
          </FormError>
          {/* Selalu terjangkau di formulir panjang; di ponsel tepat di atas navigasi bawah. */}
          <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 -mx-4 flex gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur-md md:bottom-0 md:mx-0 md:px-0">
            <Button
              type="submit"
              className="rounded-full max-md:flex-1"
              loading={save.isPending}
              disabled={isReadingCover}
            >
              Simpan
            </Button>
            <Button
              variant="ghost"
              className="rounded-full"
              disabled={save.isPending}
              onClick={() => void leave()}
            >
              Batal
            </Button>
          </div>
        </div>
      </form>
      {FetchInfo && (
        <FetchInfo
          bookId={book.id}
          values={values}
          open={fetching === 'open'}
          onClose={() => setFetching('no')}
          onApply={(change) => {
            setValues((old) => ({ ...old, ...change }))
            setErrors({})
            setApplied(Object.keys(change).length)
          }}
        />
      )}
      {warning.dialog}
    </>
  )
}

function CoverField({
  book,
  cover,
  onChange,
  isReading,
  onReading,
  disabled,
}: {
  book: BookDetail
  cover: NewCover | null
  onChange: (cover: NewCover | null) => void
  isReading: boolean
  onReading: (isReading: boolean) => void
  disabled: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  async function choose(file: File | undefined) {
    if (!file) return
    setError(null)
    onReading(true)
    try {
      const blob = await toCoverJpeg(file)
      onChange({ blob, url: URL.createObjectURL(blob) })
    } catch (cause) {
      setError(cause instanceof CoverError ? cause.message : 'Gambar ini tidak bisa dibuka.')
    } finally {
      onReading(false)
    }
  }
  return (
    <div className="flex items-center gap-5 md:flex-col md:items-stretch md:gap-3">
      <BookCover
        book={{ ...book, cover_url: cover?.url ?? book.cover_url }}
        eager
        className="w-24 shrink-0 md:w-full"
      />
      <div className="grid min-w-0 justify-items-start gap-2 md:justify-items-stretch">
        <input
          ref={input}
          type="file"
          accept="image/*"
          hidden
          aria-label="Berkas sampul"
          onChange={(event) => {
            void choose(event.target.files?.[0])
            // Berkas yang sama boleh dipilih lagi.
            event.target.value = ''
          }}
        />
        <Button
          variant="secondary"
          className="rounded-full"
          loading={isReading}
          disabled={disabled}
          onClick={() => input.current?.click()}
        >
          <ImageUp aria-hidden />
          Ganti sampul
        </Button>
        {cover && (
          <Button
            variant="ghost"
            className="rounded-full"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            <Undo2 aria-hidden />
            Sampul semula
          </Button>
        )}
        <p role="alert" className="text-sm text-destructive empty:hidden">
          {error}
        </p>
      </div>
    </div>
  )
}

function LanguageField({
  value,
  original,
  error,
  onChange,
}: {
  value: string
  original: string
  error?: string
  onChange: (code: string) => void
}) {
  const id = useId()
  const options = languageOptions([original, value])
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>Bahasa</FieldLabel>
      {/* Bawaan browser: ringan, dan di ponsel memakai pemilih milik sistem. */}
      <div className="relative">
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          className="h-11 w-full appearance-none rounded-lg border border-input bg-field pr-9 pl-3 text-base shadow-xs aria-invalid:border-destructive dense:h-9 dense:text-sm"
        >
          {options.map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
      </div>
      {error && <FieldError>{error}</FieldError>}
    </Field>
  )
}

function DescriptionField({
  value,
  error,
  onChange,
}: {
  value: string
  error?: string
  onChange: (text: string) => void
}) {
  const id = useId()
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>Deskripsi</FieldLabel>
      <Textarea
        id={id}
        value={value}
        className="max-h-96"
        aria-invalid={error ? true : undefined}
        aria-describedby={error && `${id}-error`}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  )
}

const NotFound = () => (
  <StatusMessage
    icon={BookX}
    title="Buku tidak ditemukan"
    description="Buku ini mungkin sudah dihapus atau tidak lagi dibagikan."
  >
    <Button asChild className="rounded-full">
      <Link to={catalogPath}>Kembali ke katalog</Link>
    </Button>
  </StatusMessage>
)

const Loading = () => (
  <>
    <PageHeader title="Edit buku" />
    <SkeletonGroup
      label="Memuat buku…"
      className="grid gap-x-12 gap-y-7 md:grid-cols-[11rem_minmax(0,1fr)]"
    >
      <Skeleton className="aspect-2/3 w-24 md:w-full" />
      <div className="grid max-w-2xl gap-5">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} className="h-11" />
        ))}
      </div>
    </SkeletonGroup>
  </>
)
