import { useCurrentUser } from '@/features/auth/current-user'
import { NoOfflineBooks } from '@/features/offline/OfflineCatalog'
import { asBook, isComplete, lastReadFirst, useOfflineBooks } from '@/features/offline/library'
import { OfflineBooks } from '@/features/offline/OfflineBooks'
import { Unreadable } from '@/features/offline/Unreadable'
import { fromHome } from './from-home'
import { Hero, Section } from './parts'
import { HomeSkeleton } from './skeletons'

/** Tanpa internet: hanya yang bisa dibaca sekarang juga, yaitu buku yang tersimpan di perangkat ini. */
export default function OfflineHome() {
  const user = useCurrentUser().data?.id
  const books = useOfflineBooks(user)
  if (books === 'unreadable') return <Unreadable user={user!} />
  if (!books) return <HomeSkeleton />
  const readable = books.filter(isComplete)
  if (readable.length === 0) return <NoOfflineBooks />
  const current = readable
    .map(asBook)
    .sort(lastReadFirst)
    .find(({ progress }) => progress?.status === 'reading')
  return (
    <div>
      {current && (
        <Section title="Lanjutkan membaca">
          <Hero book={current} isSaved />
        </Section>
      )}
      <Section
        title="Buku offline"
        description="Seri dan buku baru muncul lagi begitu tersambung."
      >
        <OfflineBooks books={readable} view="grid" linkState={fromHome} menu={false} />
      </Section>
    </div>
  )
}
