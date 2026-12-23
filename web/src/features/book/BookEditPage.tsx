import { useQuery } from '@tanstack/react-query'
import { BookSearch, BookX, ChevronDown, CloudAlert, ImageUp, Undo2 } from 'lucide-react'
import { lazy, Suspense, useEffect, useId, useRef, useState, type SubmitEvent } from 'react'
import {
  Link,
  useBeforeUnload,
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import { LOGIN_PATH } from '@/app/session'
import { BackLink } from '@/components/BackLink'
import { BookCover } from '@/components/BookCover'
import { FormError } from '@/components/FormError'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { serverFieldErrors } from '@/features/auth/account-fields'
import { cameFromApp } from '@/lib/came-from-app'
import { bookPath } from './book'
import {
  changesOf,
  check,
  toValues,
  type BookValues,
  type FieldErrors,
  type FieldName,
} from './edit/book-form'
import { CoverError, toCoverJpeg } from './edit/cover-image'
import { NameField, NamesField } from './edit/NameFields'
import { languageOptions } from './language'
import { bookQuery, useSaveBook, type BookDetail } from './queries'

/** Tidak dibutuhkan untuk tampilan pertama, jadi dimuat setelahnya. */
const loadConfirm = () => import('@/components/ConfirmDialog')
const ConfirmDialog = lazy(() =>
  loadConfirm().then(({ ConfirmDialog }) => ({ default: ConfirmDialog })),
)
const FetchInfoDialog = lazy(() => import('./edit/FetchInfoDialog'))

export function Component() {
  const { bookId = '' } = useParams()
  if (!/^[1-9]\d{0,14}$/.test(bookId)) return <NotFound />
  return <EditBook key={bookId} id={Number(bookId)} />
}

function EditBook({ id }: { id: number }) {
  const { data: book, error, isFetching, refetch } = useQuery(bookQuery(id))
  if (error instanceof ApiError && error.status === 404) return <NotFound />
  if (!book && error) {
    return (
      <StatusMessage icon={CloudAlert} title="Buku gagal dimuat" description={errorMessage(error)}>
        <Button className="rounded-full" loading={isFetching} onClick={() => void refetch()}>
          Coba lagi
        </Button>
      </StatusMessage>
    )
  }
  return (
    <>
      <div className="mb-2 md:mb-4">
        <BackLink to={bookPath(id)}>{book?.title ?? 'Buku'}</BackLink>
      </div>
      {book ? <EditForm book={book} /> : <Loading />}
    </>
  )
}

interface NewCover {
  blob: Blob
  url: string
}

function EditForm({ book }: { book: BookDetail }) {
  const navigate = useNavigate()
  const { state } = useLocation()
  // Dibandingkan dengan isi saat dibuka: data yang dimuat ulang tidak boleh mengganti ketikan.
  const [before] = useState(() => toValues(book))
  const [values, setValues] = useState(before)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [cover, setCover] = useState<NewCover | null>(null)
  const [fetching, setFetching] = useState<boolean | null>(null)
  /** Banyaknya isian yang baru saja diganti dari hasil pencarian. */
  const [applied, setApplied] = useState(0)
  const form = useRef<HTMLFormElement>(null)
  const mayLeave = useRef(false)
  const save = useSaveBook(book.id, () => setCover(null))
  const changes = changesOf(before, values)
  const isDirty = cover !== null || Object.keys(changes).length > 0

  useEffect(() => () => void (cover && URL.revokeObjectURL(cover.url)), [cover])
  useEffect(() => {
    // Isian salah yang pertama, menurut urutannya di layar.
    form.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()
  }, [errors])

  const [asked, setAsked] = useState(false)
  useEffect(() => {
    // Gagal di sini tidak apa-apa: dicoba lagi saat dibutuhkan.
    loadConfirm().catch(() => {})
  }, [])
  const blocker = useBlocker(
    // Sesi yang habis tetap boleh membuka halaman login.
    ({ nextLocation }) => isDirty && !mayLeave.current && nextLocation.pathname !== LOGIN_PATH,
  )
  // Tetap terpasang setelah pertama kali, supaya animasi menutupnya utuh.
  if (blocker.state === 'blocked' && !asked) setAsked(true)
  useBeforeUnload((event) => {
    if (isDirty) event.preventDefault()
  })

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

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending) return
    const problems = check(values)
    setErrors(problems)
    save.reset()
    if (Object.keys(problems).length > 0) return
    save.mutate(
      { cover: cover?.blob ?? null, changes },
      {
        onSuccess: () => {
          mayLeave.current = true
          if (isDirty) toast.success('Perubahan disimpan')
          void leave()
        },
        onError: (error) => {
          const refused = Object.entries(serverFieldErrors(error))
          setErrors(Object.fromEntries(refused.map(([name, text]) => [name, `Isian ini ${text}.`])))
        },
      },
    )
  }

  return (
    <>
      <PageHeader
        title="Edit buku"
        actions={
          <Button variant="secondary" className="rounded-full" onClick={() => setFetching(true)}>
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
        className="grid gap-x-12 gap-y-7 md:grid-cols-[11rem_minmax(0,1fr)]"
      >
        <CoverField book={book} cover={cover} onChange={setCover} disabled={save.isPending} />
        <div className="grid max-w-2xl min-w-0 gap-5">
          <TextField label="Judul" autoComplete="off" {...bind('title')} />
          <NamesField
            label="Penulis"
            itemLabel="penulis"
            source="author"
            names={values.authors}
            onChange={(names) => set('authors', names)}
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
            error={errors.tags}
          />
          <DescriptionField
            value={values.description}
            error={errors.description}
            onChange={(description) => set('description', description)}
          />
          <FormError>
            {save.isError && Object.keys(errors).length === 0 && errorMessage(save.error)}
          </FormError>
          {/* Selalu terjangkau di formulir panjang; di ponsel tepat di atas navigasi bawah. */}
          <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 -mx-4 flex gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur-md md:bottom-0 md:mx-0 md:px-0">
            <Button type="submit" className="rounded-full max-md:flex-1" loading={save.isPending}>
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
      {fetching !== null && (
        <Suspense>
          <FetchInfoDialog
            bookId={book.id}
            values={values}
            open={fetching}
            onClose={() => setFetching(false)}
            onApply={(change) => {
              setValues((old) => ({ ...old, ...change }))
              setErrors({})
              setApplied(Object.keys(change).length)
            }}
          />
        </Suspense>
      )}
      {asked && (
        <Suspense>
          <ConfirmDialog
            open={blocker.state === 'blocked'}
            // Setelah "Buang", reset akan menahan lagi navigasi yang sedang berjalan.
            onClose={() => !mayLeave.current && blocker.reset?.()}
            title="Buang perubahan?"
            description="Perubahan pada buku ini belum disimpan."
            confirmLabel="Buang"
            cancelLabel="Lanjut mengedit"
            destructive
            onConfirm={() => {
              mayLeave.current = true
              blocker.proceed?.()
            }}
          />
        </Suspense>
      )}
    </>
  )
}

function CoverField({
  book,
  cover,
  onChange,
  disabled,
}: {
  book: BookDetail
  cover: NewCover | null
  onChange: (cover: NewCover | null) => void
  disabled: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  async function choose(file: File | undefined) {
    if (!file) return
    setError(null)
    setReading(true)
    try {
      const blob = await toCoverJpeg(file)
      onChange({ blob, url: URL.createObjectURL(blob) })
    } catch (cause) {
      setError(cause instanceof CoverError ? cause.message : 'Gambar ini tidak bisa dibuka.')
    } finally {
      setReading(false)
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
          loading={reading}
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
    description="Buku ini mungkin sudah dihapus."
  >
    <Button asChild className="rounded-full">
      <Link to="/">Kembali ke katalog</Link>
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
