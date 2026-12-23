import type { BookDetail } from '@/features/book/queries'
import { count } from './format'

type Counts = BookDetail['my_annotation_counts']

export const countTotal = ({ bookmarks, highlights, notes }: Counts) =>
  bookmarks + highlights + notes

/** Hanya yang ada; kosong bila tidak ada satu pun. */
export const countsText = ({ bookmarks, highlights, notes }: Counts) =>
  [
    highlights > 0 && `${count(highlights)} highlight`,
    notes > 0 && `${count(notes)} catatan`,
    bookmarks > 0 && `${count(bookmarks)} bookmark`,
  ]
    .filter(Boolean)
    .join(', ')
