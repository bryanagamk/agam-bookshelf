import { BookItems } from '@/features/catalog/BookItems'
import type { CatalogView } from '@/features/catalog/catalog-view'
import { asBook, isComplete, type ListedBook } from './library'
import { OfflineMark } from './OfflineMark'
import { useSaveState } from './saver'

/** Yang terakhir dibaca lebih dulu. */
export function OfflineBooks({
  books,
  view,
  linkState,
  menu,
}: {
  books: readonly ListedBook[]
  view: CatalogView
  linkState?: object
  menu?: boolean
}) {
  const unfinished = new Map(books.filter((book) => !isComplete(book)).map((book) => [book.id, book]))
  const sorted = books
    .map(asBook)
    .sort(
      (a, b) =>
        (b.progress?.client_updated_at ?? '').localeCompare(a.progress?.client_updated_at ?? '') ||
        a.title.localeCompare(b.title, 'id'),
    )
  return (
    <BookItems
      books={sorted}
      view={view}
      linkState={linkState}
      menu={menu}
      markOf={({ id }) => {
        const book = unfinished.get(id)
        return book ? <SavingMark book={book} /> : <OfflineMark />
      }}
    />
  )
}

function SavingMark({ book }: { book: ListedBook }) {
  const phase = useSaveState(book.user, book.id)?.phase
  const percent = `${Math.floor((book.received / book.size) * 100)}%`
  return (
    <OfflineMark className="bg-secondary text-secondary-foreground ring-foreground/20">
      {phase === 'failed'
        ? 'Gagal disimpan'
        : `${phase === 'waiting' ? 'Tertunda' : 'Menyimpan'} ${percent}`}
    </OfflineMark>
  )
}
