import { useQuery } from '@tanstack/react-query'
import { Bookmark, ChevronRight, CloudAlert, Highlighter, NotebookPen } from 'lucide-react'
import { Link } from 'react-router'
import { errorMessage } from '@/api/errors'
import { BookCover } from '@/components/BookCover'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Notice } from '@/features/catalog/Notice'
import { fromApp } from '@/lib/came-from-app'
import { cn } from '@/lib/utils'
import { count } from './format'
import { bookAnnotationsPath } from './params'
import { annotatedBooksQuery, type AnnotatedBook } from './queries'

/** Semua buku yang punya anotasi, yang terakhir dianotasi di atas. */
export function AnnotatedBooks() {
  const { data: books, error, isFetching, refetch } = useQuery(annotatedBooksQuery)
  if (!books && error) {
    return (
      <Notice icon={CloudAlert} title="Anotasi gagal dimuat" description={errorMessage(error)}>
        <Button className="rounded-full" loading={isFetching} onClick={() => void refetch()}>
          Coba lagi
        </Button>
      </Notice>
    )
  }
  if (!books) {
    return (
      <SkeletonGroup label="Memuat anotasi…" className="mt-6 grid max-w-3xl gap-6 md:mt-8">
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex items-center gap-4">
            <Skeleton className="h-21 w-14 rounded-md" />
            <div className="grid flex-1 gap-2">
              <Skeleton className="h-5 w-3/5" />
              <Skeleton className="h-4 w-2/5" />
            </div>
          </div>
        ))}
      </SkeletonGroup>
    )
  }
  if (books.length === 0) {
    return (
      <Notice
        icon={Highlighter}
        title="Belum ada anotasi"
        description="Beri bookmark, highlight, atau catatan saat membaca. Bukunya terkumpul di sini."
      >
        <Button asChild className="rounded-full">
          <Link to="/">Buka katalog</Link>
        </Button>
      </Notice>
    )
  }
  return <BookList books={books} pathOf={bookAnnotationsPath} className="mt-4 md:mt-6" />
}

/** Dipakai juga untuk anotasi user lain di halaman admin; `pathOf` = tujuan barisnya. */
export function BookList(props: {
  books: AnnotatedBook[]
  pathOf: (bookId: number) => string
  className?: string
}) {
  const { books, pathOf, className } = props
  return (
    <ul aria-label="Buku dengan anotasi" className={cn('max-w-3xl divide-y', className)}>
      {books.map((item) => (
        <BookRow key={item.book.id} item={item} to={pathOf(item.book.id)} />
      ))}
    </ul>
  )
}

function BookRow({ item: { book, counts }, to }: { item: AnnotatedBook; to: string }) {
  return (
    <li>
      <Link to={to} state={fromApp} className="group flex items-center gap-4 rounded-md py-4">
        <BookCover book={{ ...book, authors: [] }} className="w-14 shrink-0 rounded-md" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 font-semibold break-words decoration-1 underline-offset-4 group-hover:underline">
            {book.title}
          </span>
          <span className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <Count icon={Bookmark} value={counts.bookmarks} label="bookmark" />
            <Count icon={Highlighter} value={counts.highlights} label="highlight" />
            <Count icon={NotebookPen} value={counts.notes} label="catatan" />
          </span>
        </span>
        <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  )
}

function Count(props: { icon: typeof Bookmark; value: number; label: string }) {
  const { icon: Icon, value, label } = props
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
      <Icon aria-hidden className={cn('size-4', value > 0 && 'text-primary')} />
      <span>
        <span className={cn(value > 0 && 'font-semibold text-foreground')}>{count(value)}</span>{' '}
        {label}
      </span>
    </span>
  )
}
