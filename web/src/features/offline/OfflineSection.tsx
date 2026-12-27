import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Section } from '@/features/auth/ProfileSection'
import { bookPath } from '@/features/book/book'
import { fromApp } from '@/lib/came-from-app'
import type { Pending } from '@/lib/pending'
import { dropPending, unsentText, useGoneBooks } from './gone'
import { asBook, isComplete, useOfflineBooks, type ListedBook } from './library'
import { RemoveDialog } from './RemoveDialog'
import { useSavedIds } from './saved'
import { useSaveState } from './saver'
import { size } from './size'
import { RetryButton } from './Unreadable'

const ID = 'buku-offline'

/** Tidak tampil bila tidak ada yang perlu dikelola. */
export function OfflineSection({ user }: { user: number }) {
  const listed = useOfflineBooks(user)
  const hasSaved = useSavedIds(user).size > 0
  // Tanpa buku yang tercatat, tidak ada yang perlu dikhawatirkan pengguna.
  const isUnreadable = listed === 'unreadable' && hasSaved
  const books = listed === 'unreadable' ? null : listed
  const gone = useGoneBooks(user)
  const [removing, setRemoving] = useState<{ id: number; title: string } | null>(null)
  const [asking, setAsking] = useState(false)
  const { hash } = useLocation()
  const top = useRef<HTMLDivElement>(null)
  const isShown = (books?.length ?? 0) > 0 || gone.length > 0 || isUnreadable
  // Dimuat belakangan, jadi browser belum bisa menggulir ke sini sendiri.
  useEffect(() => {
    if (isShown && hash === `#${ID}`) top.current?.scrollIntoView({ block: 'start' })
  }, [isShown, hash])

  if (!isShown) return null
  const total = books?.reduce((sum, { received }) => sum + received, 0) ?? 0
  return (
    <div ref={top} className="scroll-mt-16 md:scroll-mt-0">
      <Section
        id={ID}
        title="Buku offline"
        description={
          isUnreadable
            ? 'Penyimpanan perangkat ini sedang tidak menjawab.'
            : books?.length
              ? `${books.length} buku, ${size(total)}. Tersimpan di dalam aplikasi ini, hanya di perangkat ini.`
              : 'Tidak ada buku yang tersimpan di perangkat ini.'
        }
      >
        {isUnreadable && (
          <div className="mb-3 flex items-center justify-between gap-3">
            <p>Buku offline tidak bisa dibaca.</p>
            <RetryButton user={user} size="sm" />
          </div>
        )}
        <ul className="-my-3 divide-y">
          {gone.map((book) => (
            <GoneBook key={book.id} user={user} {...book} />
          ))}
          {books?.map((book) => (
            <SavedBook
              key={book.id}
              book={book}
              onRemove={() => {
                setRemoving(book.detail)
                setAsking(true)
              }}
            />
          ))}
        </ul>
      </Section>
      <RemoveDialog user={user} book={removing} open={asking} onClose={() => setAsking(false)} />
    </div>
  )
}

function SavedBook({ book, onRemove }: { book: ListedBook; onRemove: () => void }) {
  const state = useSaveState(book.user, book.id)
  const { title } = book.detail
  const percent = Math.floor((book.received / book.size) * 100)
  return (
    <li className="flex items-center gap-3 py-3">
      <Link
        to={bookPath(book.id)}
        state={fromApp}
        className="group flex min-w-0 flex-1 items-center gap-4 rounded-md"
      >
        <BookCover book={asBook(book)} className="w-10 shrink-0 rounded-sm" />
        <span className="min-w-0">
          <span className="line-clamp-2 leading-snug font-medium break-words group-hover:underline">
            {title}
          </span>
          <span className="mt-0.5 block text-sm text-muted-foreground">
            {isComplete(book)
              ? size(book.size)
              : state?.phase === 'failed'
                ? state.message
                : `${percent}% dari ${size(book.size)}`}
          </span>
        </span>
      </Link>
      <Button
        variant="ghost"
        className="rounded-full"
        aria-label={`Hapus “${title}” dari perangkat`}
        onClick={onRemove}
      >
        Hapus
      </Button>
    </li>
  )
}

/** Dihapus dari perpustakaan, atau dibuat privat, sebelum tulisan pengguna tentangnya terkirim. */
function GoneBook({
  user,
  id,
  title,
  changes,
  drafts,
}: { user: number; id: number; title: string } & Pending) {
  const [asking, setAsking] = useState(false)
  const text = unsentText(user, id)
  return (
    <li className="py-3">
      <p className="leading-snug font-medium break-words">{title}</p>
      <p className="mt-0.5 text-sm text-muted-foreground">
        Tidak lagi tersedia di perpustakaan, jadi {changes + drafts} perubahan Anda tidak bisa dikirim.
        {text && ' Salin tulisannya bila masih dibutuhkan.'}
      </p>
      <div className="mt-2 flex gap-2">
        {text && (
          <Button
            variant="secondary"
            className="rounded-full"
            onClick={() =>
              void navigator.clipboard.writeText(text).then(
                () => toast.success('Tulisan disalin.'),
                () => toast.error('Tulisan tidak bisa disalin di browser ini.'),
              )
            }
          >
            Salin tulisan
          </Button>
        )}
        <Button variant="ghost" className="rounded-full" onClick={() => setAsking(true)}>
          Hapus
        </Button>
      </div>
      <ConfirmDialog
        destructive
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => dropPending(user, id)}
        title="Hapus yang belum terkirim?"
        description={`${changes + drafts} perubahan Anda untuk “${title}” hanya ada di perangkat ini.`}
        confirmLabel="Hapus"
      />
    </li>
  )
}
