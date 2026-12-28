import { delay, http, HttpResponse } from 'msw'
import type { components } from '@/api/schema'
import type { Book } from '@/features/book/book'
import type { BookDetail } from '@/features/book/queries'
import type { Shelf } from '@/features/shelves/queries'

type EnrichCandidate = components['schemas']['EnrichCandidate']
type MockShelf = Pick<Shelf, 'id' | 'name' | 'is_public'> & { mine: boolean; books: Set<number> }

const SCENARIO_KEY = 'agam.mock.books'
const SCENARIOS = ['biasa', 'kosong', 'satu', 'banyak', 'gagal'] as const

const PEOPLE = [
  'Ratna Wulandari',
  'Bagus Hartono',
  'Nadia Prameswari',
  'Yusuf Maulana',
  'Clara Situmorang',
  'I Made Suryadi',
  'Tigor Siregar',
  'Halimah Zahra',
  'Dimas Anggara',
  'Laksmi Dewanti',
  'Gregorius Tan',
  'Marlina Sihombing',
  'Fajar Nugraha',
  'Sekar Kinanti',
  'Anwar Basri',
]
const SUBJECTS = [
  'Angin Muson',
  'Kota Pelabuhan',
  'Dapur Nenek',
  'Sungai yang Pulang',
  'Rumah Panggung',
  'Pasar Malam',
  'Kebun Kopi',
  'Peta Rempah',
  'Hujan di Bulan Kemarau',
  'Kereta Terakhir',
  'Gunung dan Kabut',
  'Warung Kopi',
  'Surat dari Seberang',
  'Langit Khatulistiwa',
  'Benang Tenun',
]
const FORMS = ['', 'Sejarah ', 'Catatan ', 'Seni Merawat ', 'Pengantar ', 'Kisah ']
const PUBLISHERS = [
  'Pustaka Pesisir',
  'Gramedia Pustaka Utama',
  'Bentang Pustaka',
  'Penerbit Universitas Khatulistiwa Raya',
  'Mizan',
  "O'Reilly Media, Inc.",
  'Balai Pustaka',
  'Komunitas Bambu',
]
const TAGS = ['novel', 'sejarah', 'esai', 'masakan', 'sains', 'keuangan', 'puisi', 'anak']

function book(id: number, change: Partial<Book> = {}): Book {
  const at = (list: string[], step: number) => list[(id * step) % list.length]!
  const created = new Date(Date.UTC(2026, 11, 20) - id * 7 * 3_600_000).toISOString().slice(0, 19)
  const inSeries = id % 6 === 0
  return {
    id,
    title: `${FORMS[Math.floor(id / 15) % FORMS.length]}${at(SUBJECTS, 4)}`,
    authors: id % 9 === 0 && id % 15 !== 0 ? [at(PEOPLE, 7), at(PEOPLE, 11)] : [at(PEOPLE, 7)],
    tags: [at(TAGS, 3), at(TAGS, 5)].filter((tag, index, all) => all.indexOf(tag) === index),
    series: inSeries ? 'Trilogi Pesisir' : null,
    series_index: inSeries ? Math.floor(id / 6) : null,
    language: { 4: 'en', 7: 'jv', 9: 'und' }[id % 11] ?? 'id',
    published_year: 1980 + ((id * 13) % 46),
    page_count: 90 + ((id * 37) % 500),
    download_allowed: false,
    is_private: false,
    cover_url: id % 5 === 0 ? null : `/api/books/${id}/cover?v=1`,
    progress: null,
    created_at: `${created}Z`,
    updated_at: `${created}Z`,
    ...change,
  }
}

function reading(id: number, percentage: number, pageCount: number): Partial<Book> {
  const time = new Date(Date.UTC(2026, 11, 22) - id * 3_600_000).toISOString().slice(0, 19) + 'Z'
  return {
    page_count: pageCount,
    progress: {
      book_id: id,
      page: Math.max(1, Math.round((percentage / 100) * pageCount)),
      percentage,
      status: percentage >= 99 ? 'finished' : 'reading',
      client_updated_at: time,
      updated_at: time,
    },
  }
}

/** Sengaja tidak rapi: judul sangat panjang, tanpa penulis, tanpa sampul, sampul rusak, mendatar. */
const MESSY: Book[] = [
  book(1, reading(1, 42, 260)),
  book(2, {
    title:
      'Prosiding Seminar Nasional Pengelolaan Arsip Digital, Perpustakaan Komunitas, dan Pelestarian Naskah Kuno Nusantara di Era Keterbukaan Informasi: Tantangan, Peluang, serta Rekomendasi Kebijakan (Edisi Revisi)',
    authors: [
      'Panitia Seminar Nasional Pengelolaan Arsip Digital',
      'Nadia Prameswari',
      'Bagus Hartono',
    ],
    cover_url: null,
    ...reading(2, 0.2, 640),
  }),
  book(3, {
    title: 'scan_0001_final_REVISI(2).pdf',
    authors: [],
    cover_url: null,
    published_year: null,
  }),
  book(4, reading(4, 100, 180)),
  book(5, {
    title: 'Pneumonoultramicroscopicsilicovolcanoconiosisdanistilahkedokteranlainnya',
    authors: [],
  }),
  book(6, { title: 'Slide Kuliah Arsitektur Tropis' }),
  book(7, { title: 'Sampul yang Rusak', ...reading(7, 71, 320) }),
  book(8, reading(8, 100, 210)),
]
const WIDE_COVER = 6
const BROKEN_COVER = 7

const LONG_DESCRIPTION = Array.from(
  { length: 8 },
  (_, index) =>
    `Bagian ${index + 1} membahas cara komunitas merawat naskah, dari pencatatan sederhana sampai pemindaian, beserta kesalahan yang sering terjadi dan biaya yang jarang dihitung sejak awal.`,
).join('\n\n')

const publisherOf = ({ id }: Book) =>
  id === 3 ? '' : PUBLISHERS[Math.floor(((id * 7) % 23) / 3) % PUBLISHERS.length]!

/** Buku 2 berdeskripsi sangat panjang; buku 3 hampir tanpa metadata. */
function detail(item: Book, my_shelf_ids: number[] = []): BookDetail {
  const bare = item.id === 3
  const marked = item.progress ? item.id : 0
  return {
    ...item,
    description: bare
      ? ''
      : item.id === 2
        ? LONG_DESCRIPTION
        : `${item.title} mengikuti orang-orang yang hidupnya berubah oleh laut, pasar, dan surat yang datang terlambat. Ditulis dengan bahasa yang tenang dan penuh detail keseharian.`,
    isbn: bare ? '' : `97860200${String(item.id).padStart(5, '0')}`,
    publisher: publisherOf(item),
    file_size_bytes: item.page_count * 31_000,
    file_sha256: String(item.id).padStart(64, '0'),
    my_annotation_counts: { bookmarks: marked, highlights: marked * 3, notes: marked },
    my_shelf_ids,
    can_edit: false,
    uploader: bare ? null : { display_name: 'Siti Rahma', is_you: false },
  }
}

/** Dua buku berjudul sama dan satu yang hampir tanpa data, seperti hasil sungguhan. */
const candidates = (title: string): EnrichCandidate[] => [
  {
    source: 'open_library',
    source_id: 'OL1W',
    title,
    authors: ['Halimah Zahra', 'Dimas Prakoso'],
    description: null,
    isbn: '9786020000001',
    publisher: 'Gramedia Pustaka Utama',
    published_year: 1994,
    language: null,
    cover_image_url: null,
    tags: ['Fiction'],
  },
  {
    source: 'open_library',
    source_id: 'OL2W',
    title: `${title}: Kumpulan Sajak`,
    authors: ['Mochtar Suryadi'],
    description: 'Sajak-sajak tentang rumah, laut, dan orang yang pergi.',
    isbn: null,
    publisher: null,
    published_year: null,
    language: 'id',
    cover_image_url: null,
    tags: ['Fiction'],
  },
  {
    source: 'google_books',
    source_id: 'g1',
    title,
    authors: [],
    description: null,
    isbn: null,
    publisher: null,
    published_year: 2011,
    language: 'en',
    cover_image_url: null,
    tags: ['Fiction'],
  },
]

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => book(from + index))
const PALETTES = [
  ['#e9b872', '#c8553d', '#33200f'],
  ['#12304f', '#e9e0cc', '#f4ead5'],
  ['#fbf7ee', '#2f7d68', '#1d3d35'],
  ['#7d1f34', '#e8a54b', '#fbe7d0'],
  ['#1f2b27', '#f3b84b', '#f6efe0'],
  ['#f4d8c6', '#b5482a', '#5b2314'],
]

function cover(item: Book): string {
  const [paper, art, ink] = PALETTES[item.id % PALETTES.length]!
  if (item.id === WIDE_COVER)
    return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450" fill="${paper}"/><rect x="60" y="250" width="300" height="24" fill="${art}"/><text x="60" y="210" font-family="Georgia" font-size="64" fill="${ink}">Arsitektur Tropis</text></svg>`
  const words = item.title.split(' ').slice(0, 5)
  const shift = (item.id * 29) % 90
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="${paper}"/><circle cx="${150 + shift}" cy="400" r="${90 + shift / 2}" fill="${art}"/><path d="M0 ${470 + shift / 3}q100-50 200 0t200 0V600H0z" fill="${ink}" opacity=".85"/>${words
    .map(
      (word, index) =>
        `<text x="34" y="${74 + index * 50}" font-family="Georgia" font-weight="700" font-size="${word.length > 11 ? 34 : 44}" fill="${ink}">${word}</text>`,
    )
    .join('')}</svg>`
}

const isReading = ({ progress }: Book) => progress?.status === 'reading'
const isFinished = ({ progress }: Book) => progress?.status === 'finished'
const finishedAt = ({ progress }: Book) => progress?.client_updated_at ?? ''
const readAt = (item: Book) => item.progress?.updated_at ?? ''
const byTitle = (a: Book, b: Book) => a.title.localeCompare(b.title, 'id')
/** Tanpa nomor di akhir serinya, tanpa seri di akhir semuanya. */
const bySeries = (a: Book, b: Book) =>
  Number(!a.series) - Number(!b.series) ||
  (a.series ?? '').localeCompare(b.series ?? '', 'id', { sensitivity: 'accent' }) ||
  (a.series_index ?? Infinity) - (b.series_index ?? Infinity) ||
  byTitle(a, b)
const byCreated = (a: Book, b: Book) => b.created_at.localeCompare(a.created_at)
const failure = () =>
  HttpResponse.json(
    {
      error: {
        code: 'internal_error',
        message: 'Terjadi kesalahan di server.',
      },
    },
    { status: 500 },
  )

/**
 * Katalog contoh yang mengikuti parameter API. `/?mock_books=…` memilih isinya di tab itu: `biasa`
 * (60 buku, sengaja tidak rapi), `kosong`, `satu`, `banyak` (600), atau `gagal` (halaman kedua gagal
 * sampai "Coba lagi" ditekan).
 */
export function catalogHandlers(isAdmin: () => boolean) {
  const wanted = new URLSearchParams(location.search).get('mock_books')
  if (SCENARIOS.some((name) => name === wanted)) sessionStorage.setItem(SCENARIO_KEY, wanted!)
  const scenario = sessionStorage.getItem(SCENARIO_KEY) ?? 'biasa'
  const books = { kosong: [], satu: [book(1)] }[scenario] ?? [
    ...MESSY,
    ...range(9, scenario === 'banyak' ? 600 : 60),
  ]
  // Client mencoba ulang 5xx dua kali, jadi tiga kegagalan baru sampai ke user.
  let failures = scenario === 'gagal' ? 3 : 0

  const booksIn = (series: string) => books.filter((item) => item.series === series).sort(bySeries)

  function names(pick: (item: Book) => string[], more?: (name: string) => object) {
    const counts = new Map<string, number>()
    for (const name of books.flatMap(pick)) counts.set(name, (counts.get(name) ?? 0) + 1)
    return ({ request }: { request: Request }) => {
      const search = new URL(request.url).searchParams
      const q = search.get('q')?.toLowerCase() ?? ''
      const items = [...counts]
        .map(([name, book_count], id) => ({ id: id + 1, name, book_count }))
        .filter(({ name }) => name.toLowerCase().startsWith(q))
        .sort((a, b) => a.name.localeCompare(b.name, 'id'))
      if (search.get('sort') === 'book_count') items.sort((a, b) => b.book_count - a.book_count)
      return HttpResponse.json({
        items: items.map((item) => ({ ...item, ...more?.(item.name) })),
        next_cursor: null,
      })
    }
  }

  /** Isian yang tidak ada di `Book`, dan sampul pengganti. */
  const edits = new Map<number, Partial<BookDetail>>()
  const covers = new Map<number, ArrayBuffer>()
  const find = (id: unknown) => books.find((item) => item.id === Number(id))
  const missing = () =>
    HttpResponse.json(
      { error: { code: 'not_found', message: 'Data tidak ditemukan.' } },
      { status: 404 },
    )

  const shelves: MockShelf[] = [
    { id: 1, name: 'Bacaan malam', is_public: false, mine: true, books: new Set([1, 4, 11, 22]) },
    { id: 2, name: 'Untuk Kakak', is_public: true, mine: true, books: new Set() },
    { id: 3, name: 'Sastra pesisir', is_public: true, mine: false, books: new Set([6, 12, 18]) },
  ]
  let nextShelf = 4
  const shown = ({ id, name, is_public, mine, books: inside }: MockShelf): Shelf => ({
    id,
    name,
    is_public,
    is_owner: mine,
    owner: mine ? { id: 2, display_name: 'Budi' } : { id: 3, display_name: 'Siti Rahma' },
    book_count: inside.size,
  })
  const full = (item: Book): BookDetail => {
    const inside = shelves.filter(({ mine, books }) => mine && books.has(item.id))
    return {
      ...detail(
        item,
        inside.map(({ id }) => id),
      ),
      ...edits.get(item.id),
      can_edit: isAdmin(),
    }
  }
  const findShelf = (id: unknown) => shelves.find((item) => item.id === Number(id))
  const isTaken = (name: string | undefined, id?: number) =>
    shelves.some((item) => item.mine && item.name === name && item.id !== id)
  const duplicate = () =>
    HttpResponse.json(
      { error: { code: 'duplicate', message: 'Anda sudah punya rak dengan nama ini.' } },
      { status: 409 },
    )

  /** Menjawab `listBooks`, juga untuk isi satu rak. */
  async function list(request: Request, from: Book[]) {
    await delay(250)
    const search = new URL(request.url).searchParams
    const terms = (search.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const sort = search.get('sort')
    const matches = (name: string, values: string[]) => {
      const wanted = search.getAll(name)
      return wanted.length === 0 || values.some((value) => wanted.includes(value))
    }
    const items = from.filter((item) => {
      const words = [item.title, ...item.authors, ...item.tags, item.series ?? '']
        .join(' ')
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
      return (
        terms.every((term) => words.some((word) => word.startsWith(term))) &&
        // Akun tiruannya admin atau pembaca, yang belum mengunggah apa pun.
        search.get('uploaded_by_me') !== 'true' &&
        // Buku tiruan tidak punya rata-rata; sebagian belum diulas.
        (item.id % 6) >= Number(search.get('min_rating') ?? 0) &&
        matches('language', [item.language]) &&
        matches('tag', item.tags) &&
        matches('author', item.authors) &&
        matches('publisher', [publisherOf(item)]) &&
        matches('series', [item.series ?? ''])
      )
    })
    items.sort(byCreated)
    if (sort === 'title') items.sort(byTitle)
    if (sort === 'series') items.sort(bySeries)
    if (sort === 'last_read') items.sort((a, b) => readAt(b).localeCompare(readAt(a)))
    const start = Number(search.get('cursor') ?? 0)
    if (start > 0 && failures > 0) {
      failures -= 1
      return failure()
    }
    const end = start + Number(search.get('limit') ?? 24)
    return HttpResponse.json({
      items: items.slice(start, end),
      next_cursor: end < items.length ? String(end) : null,
    })
  }

  return [
    http.get('*/api/shelves', () => HttpResponse.json({ items: shelves.map(shown) })),
    http.post('*/api/shelves', async ({ request }) => {
      const body = (await request.json()) as { name: string; is_public?: boolean }
      if (isTaken(body.name)) return duplicate()
      const shelf = {
        id: nextShelf++,
        is_public: false,
        ...body,
        mine: true,
        books: new Set<number>(),
      }
      shelves.push(shelf)
      return HttpResponse.json(shown(shelf), { status: 201 })
    }),
    http.patch('*/api/shelves/:shelfId', async ({ params, request }) => {
      const shelf = findShelf(params.shelfId)
      if (!shelf) return missing()
      const change = (await request.json()) as { name?: string; is_public?: boolean }
      if (isTaken(change.name, shelf.id)) return duplicate()
      return HttpResponse.json(shown(Object.assign(shelf, change)))
    }),
    http.delete('*/api/shelves/:shelfId', ({ params }) => {
      const shelf = findShelf(params.shelfId)
      if (!shelf) return missing()
      shelves.splice(shelves.indexOf(shelf), 1)
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('*/api/shelves/:shelfId/books', ({ params, request }) => {
      const shelf = findShelf(params.shelfId)
      if (!shelf) return missing()
      return list(
        request,
        books.filter(({ id }) => shelf.books.has(id)),
      )
    }),
    http.post('*/api/shelves/:shelfId/books/:bookId', ({ params }) => {
      const shelf = findShelf(params.shelfId)
      if (!shelf || !find(params.bookId)) return missing()
      shelf.books.add(Number(params.bookId))
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete('*/api/shelves/:shelfId/books/:bookId', ({ params }) => {
      const shelf = findShelf(params.shelfId)
      if (!shelf) return missing()
      shelf.books.delete(Number(params.bookId))
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('*/api/books/:bookId', ({ params }) => {
      if (!/^\d+$/.test(String(params.bookId))) return
      const item = find(params.bookId)
      if (!item) return missing()
      return HttpResponse.json(full(item))
    }),
    http.put('*/api/books/:bookId/progress', async ({ params, request }) => {
      const item = find(params.bookId)
      if (!item) return missing()
      const change = (await request.json()) as Partial<NonNullable<Book['progress']>>
      const finished = item.progress?.status === 'finished' || Number(change.percentage) >= 99
      if (change.page) change.status ??= finished ? 'finished' : 'reading'
      item.progress = {
        book_id: item.id,
        page: 1,
        percentage: 0,
        status: 'unread',
        ...item.progress,
        ...change,
        client_updated_at: change.client_updated_at!,
        updated_at: change.client_updated_at!,
      }
      return HttpResponse.json({ ...item.progress, applied: true })
    }),
    http.patch('*/api/books/:bookId', async ({ params, request }) => {
      const item = find(params.bookId)
      if (!item) return missing()
      await delay(400)
      const change = (await request.json()) as Partial<BookDetail>
      if (change.series === null) change.series_index = null
      edits.set(item.id, { ...edits.get(item.id), ...change })
      return HttpResponse.json(full(Object.assign(item, change)))
    }),
    http.put('*/api/books/:bookId/cover', async ({ params, request }) => {
      const item = find(params.bookId)
      if (!item) return missing()
      covers.set(item.id, await request.arrayBuffer())
      item.cover_url = `/api/books/${item.id}/cover?v=${Date.now()}`
      return HttpResponse.json(full(item))
    }),
    http.get('*/api/books/:bookId/enrich', async ({ request }) => {
      await delay(900)
      const search = new URL(request.url).searchParams
      const title = search.get('title')
      const isbn = search.get('isbn')
      const found = title && !/scan|kosong/i.test(title)
      return HttpResponse.json({
        query: { isbn, title, author: search.get('author') },
        candidates: found ? candidates(title) : [],
      })
    }),
    http.get('*/api/books/:bookId/delete-impact', ({ params }) => {
      const item = find(params.bookId)
      if (!item) return missing()
      const counts = detail(item).my_annotation_counts
      return HttpResponse.json({
        book_id: item.id,
        annotation_count: counts.bookmarks + counts.highlights + counts.notes,
        bookmark_count: counts.bookmarks,
        highlight_count: counts.highlights,
        note_count: counts.notes,
        review_count: item.progress ? 2 : 0,
        affected_user_count: item.progress ? 2 : 0,
        shelf_count: item.progress ? 1 : 0,
      })
    }),
    http.delete('*/api/books/:bookId', ({ params }) => {
      const item = find(params.bookId)
      if (!item) return missing()
      books.splice(books.indexOf(item), 1)
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('*/api/books/continue-reading', ({ request }) => {
      const limit = Number(new URL(request.url).searchParams.get('limit') ?? 12)
      const items = books.filter(isReading)
      items.sort((a, b) => readAt(b).localeCompare(readAt(a)))
      return HttpResponse.json({ items: items.slice(0, limit) })
    }),
    http.get('*/api/books/:bookId/cover', ({ params }) => {
      const item = books.find(({ id }) => id === Number(params.bookId))
      const replaced = covers.get(Number(params.bookId))
      if (replaced) return new HttpResponse(replaced, { headers: { 'Content-Type': 'image/jpeg' } })
      if (!item || item.id === BROKEN_COVER) return new HttpResponse(null, { status: 404 })
      return new HttpResponse(cover(item), {
        headers: { 'Content-Type': 'image/svg+xml' },
      })
    }),
    http.get('*/api/books', ({ request }) => list(request, books)),
    http.get(
      '*/api/tags',
      names((item) => item.tags),
    ),
    http.get(
      '*/api/authors',
      names((item) => item.authors),
    ),
    http.get(
      '*/api/series',
      names(
        (item) => (item.series ? [item.series] : []),
        (name) => {
          const inside = booksIn(name)
          return {
            finished_count: inside.filter(isFinished).length,
            first_books: inside
              .slice(0, 3)
              .map(({ id, title, authors, cover_url }) => ({ id, title, authors, cover_url })),
          }
        },
      ),
    ),
    http.get('*/api/series/continue', ({ request }) => {
      const limit = Number(new URL(request.url).searchParams.get('limit') ?? 12)
      const items = [...new Set(books.flatMap(({ series }) => series ?? []))].flatMap((name) => {
        const inside = booksIn(name)
        const finished = inside.filter(isFinished)
        const next_book = inside.find((item) => !isFinished(item))
        const isListed = finished.length > 0 && next_book && !inside.some(isReading)
        const last = finished.map(finishedAt).sort().at(-1) ?? ''
        return isListed
          ? [
              {
                last,
                item: { name, book_count: inside.length, finished_count: finished.length, next_book },
              },
            ]
          : []
      })
      items.sort((a, b) => b.last.localeCompare(a.last) || a.item.name.localeCompare(b.item.name))
      return HttpResponse.json({ items: items.slice(0, limit).map(({ item }) => item) })
    }),
    http.get(
      '*/api/publishers',
      names((item) => [publisherOf(item)].filter(Boolean)),
    ),
    http.get(
      '*/api/languages',
      names((item) => [item.language]),
    ),
  ]
}
