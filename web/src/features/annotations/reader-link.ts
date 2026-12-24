import { readerPath } from '@/features/book/book'

/** A place in a book that the reader opens instead of the page where the user stopped. */
export interface ReaderLink {
  page: number
  /** The annotation whose card opens, as `AnnotationStore` names it. */
  key: string | null
}

export function readerLinkTo(
  bookId: number,
  page: number,
  annotation: { type: 'highlight' | 'note'; id: number },
): string {
  return `${readerPath(bookId)}?page=${page}&${annotation.type}=${annotation.id}`
}

export const readerPageLink = (bookId: number, page: number): string =>
  `${readerPath(bookId)}?page=${page}`

const NUMBER = /^[1-9]\d{0,14}$/

/** Null if the address asks for no page. A page beyond the end becomes the last one in the reader. */
export function readReaderLink(search: string): ReaderLink | null {
  const params = new URLSearchParams(search)
  const number = (name: string) => {
    const value = params.get(name) ?? ''
    return NUMBER.test(value) ? value : null
  }
  const page = number('page')
  if (!page) return null
  const highlight = number('highlight')
  const note = number('note')
  return { page: Number(page), key: highlight ? `h${highlight}` : note ? `n${note}` : null }
}
