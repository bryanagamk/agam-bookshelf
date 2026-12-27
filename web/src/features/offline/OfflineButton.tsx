import { useQueryClient } from '@tanstack/react-query'
import { CloudCheck } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import type { BookDetail } from '@/features/book/queries'
import { isComplete, useOfflineBooks, type ListedBook } from './library'
import { RemoveDialog } from './RemoveDialog'
import { useSavedIds } from './saved'
import { forgetBook, saveBook, useSaveState } from './saver'
import { size } from './size'
import { RetryButton } from './Unreadable'

/** Tingginya sama di semua keadaan, supaya halaman tidak bergeser. */
export function OfflineButton({ book }: { book: BookDetail }) {
  const user = useCurrentUser().data?.id
  const books = useOfflineBooks(user)
  const isSaved = useSavedIds(user).has(book.id)
  if (user === undefined || !books) return null
  if (books === 'unreadable')
    return isSaved ? (
      <Frame>
        <span className="min-w-0 flex-1 text-left leading-tight">Buku offline tidak bisa dibaca</span>
        <RetryButton user={user} size="sm" />
      </Frame>
    ) : (
      // Menyimpan akan berhasil, atau mengatakan sendiri apa yang salah.
      <Control book={book} user={user} stored={undefined} />
    )
  return <Control book={book} user={user} stored={books.find(({ id }) => id === book.id)} />
}

function Control({
  book,
  user,
  stored,
}: {
  book: BookDetail
  user: number
  stored: ListedBook | undefined
}) {
  const client = useQueryClient()
  const isOffline = useOffline()
  const state = useSaveState(user, book.id)
  const [asking, setAsking] = useState(false)
  const save = () => saveBook(client, user, book.id)
  const cancel = (
    <SmallButton onClick={() => void forgetBook(user, book.id)} label="Batal menyimpan untuk offline">
      Batal
    </SmallButton>
  )

  if (stored && isComplete(stored))
    return (
      <>
        <Frame>
          <CloudCheck aria-hidden className="size-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 text-left">
            Tersimpan offline&ensp;<Muted>{size(stored.size)}</Muted>
          </span>
          <SmallButton onClick={() => setAsking(true)} label="Hapus dari perangkat">
            Hapus
          </SmallButton>
        </Frame>
        <RemoveDialog
          user={user}
          book={book}
          open={asking}
          onClose={() => setAsking(false)}
        />
      </>
    )
  if (state?.phase === 'failed')
    return (
      <div className="grid gap-2">
        <Button variant="outline" className="w-full rounded-full" onClick={save}>
          Coba simpan lagi
        </Button>
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      </div>
    )
  if (state ?? stored) {
    const percent = stored ? Math.floor((stored.received / stored.size) * 100) : 0
    const isWaiting = state?.phase !== 'saving'
    return (
      <Frame>
        <span className="grid min-w-0 flex-1 gap-1.5">
          <span className="flex justify-between gap-3">
            <span>{isWaiting ? 'Dilanjutkan saat ada internet' : 'Menyimpan…'}</span>
            <span className="tabular-nums">{percent}%</span>
          </span>
          <Progress value={percent} aria-label="Menyimpan untuk offline" className="h-1" />
        </span>
        {cancel}
      </Frame>
    )
  }
  // Tidak bisa dimulai tanpa internet.
  if (isOffline) return null
  return (
    <Button variant="outline" className="w-full rounded-full" onClick={save}>
      Simpan untuk offline <Muted>{size(book.file_size_bytes)}</Muted>
    </Button>
  )
}

const Muted = ({ children }: { children: ReactNode }) => (
  <span className="font-normal text-muted-foreground">{children}</span>
)

const Frame = ({ children }: { children: ReactNode }) => (
  <div className="flex h-11 items-center gap-2.5 rounded-full border pr-1 pl-4 text-sm font-medium dense:h-9">
    {children}
  </div>
)

function SmallButton(props: { onClick: () => void; label: string; children: string }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="shrink-0 rounded-full"
      aria-label={props.label}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  )
}
