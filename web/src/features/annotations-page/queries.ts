import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import type { components } from '@/api/schema'
import type { AnnotationParams } from './params'

type Schemas = components['schemas']
export type AnnotationSearchItem = Schemas['AnnotationSearchItem']
export type AnnotationSearchPage = Schemas['AnnotationSearchPage']
export type BookRef = Schemas['BookRef']
export type AnnotatedBook = Schemas['AnnotatedBook']
export type BookAnnotations = Schemas['BookAnnotations']
export type Bookmark = Schemas['Bookmark']
export type Highlight = Schemas['Highlight']
export type Note = Schemas['Note']
export type ImportReport = Schemas['ImportReport']
export type ImportItem = Schemas['ImportItem']

const PAGE_SIZE = 50
/** Batas server untuk berkas import; hasil export boleh lebih besar. */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024

export const annotationsQuery = (params: AnnotationParams) =>
  infiniteQueryOptions({
    // Diawali `annotations` seperti anotasi per buku di reader; import membatalkan keduanya.
    queryKey: ['annotations', 'search', params],
    queryFn: ({ pageParam, signal }) =>
      unwrap(
        api.GET('/api/annotations', {
          params: { query: { ...params, limit: PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    // Hasil lama tetap tampil selagi pencarian berikutnya dimuat.
    placeholderData: keepPreviousData,
    // User biasanya baru kembali dari reader, tempat anotasinya berubah.
    staleTime: 0,
    networkMode: 'always',
  })

export const annotatedBooksQuery = queryOptions({
  queryKey: ['annotations', 'books'],
  queryFn: ({ signal }) =>
    unwrap(api.GET('/api/annotations/books', { signal })).then(({ items }) => items),
  staleTime: 0,
  networkMode: 'always',
})

/** Bukan cache milik reader: yang itu juga berisi perubahan yang belum terkirim. */
export const bookAnnotationsQuery = (bookId: number) =>
  queryOptions({
    queryKey: ['annotations', 'book', bookId],
    queryFn: ({ signal }) =>
      unwrap(
        api.GET('/api/books/{bookId}/annotations', { params: { path: { bookId } }, signal }),
      ),
    staleTime: 0,
    networkMode: 'always',
  })

export interface ExportFile {
  name: string
  content: Blob
}

export async function exportAnnotations(bookId: number): Promise<ExportFile> {
  const request = api.GET('/api/books/{bookId}/annotations/export', {
    params: { path: { bookId } },
    parseAs: 'blob',
  })
  const content = await unwrap(request)
  const { response } = await request
  return { name: fileNameIn(response.headers.get('Content-Disposition') ?? ''), content }
}

/** `filename*` memuat judul dalam aksara aslinya; ada hanya bila `filename` tidak bisa memuatnya. */
function fileNameIn(disposition: string): string {
  const full = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
  if (full) return decodeURIComponent(full)
  return /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'anotasi.md'
}

/** Byte dikirim apa adanya: server yang menilai apakah isinya teks yang benar. */
export const importAnnotations = (file: ArrayBuffer, dryRun: boolean): Promise<ImportReport> =>
  unwrap(
    api.POST('/api/annotations/import', {
      params: { query: { dry_run: dryRun } },
      headers: { 'Content-Type': 'text/markdown' },
      body: file as unknown as string,
      bodySerializer: (body) => body as unknown as ArrayBuffer,
    }),
  )
