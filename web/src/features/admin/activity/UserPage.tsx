import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { Link, useParams, useSearchParams } from 'react-router'
import { BackLink } from '@/components/BackLink'
import { LoadFailed } from '@/components/LoadFailed'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { BookList } from '@/features/annotations-page/AnnotatedBooks'
import { useCurrentUser, type User } from '@/features/auth/current-user'
import { ROLE_NAMES } from '@/features/auth/roles'
import { fromApp } from '@/lib/came-from-app'
import { initials } from '@/lib/initials'
import { usePageTitle } from '@/lib/use-page-title'
import { userAnnotationsPath, userPath, usersPath, userShelfPath } from '../paths'
import { Nothing, RowsSkeleton, TAB_TITLE, UserNotFound, Visibility } from './parts'
import {
  idIn,
  isGone,
  userAnnotatedBooksQuery,
  userQuery,
  userReadingQuery,
  userShelvesQuery,
} from './queries'
import { UserBooks } from './UserBooks'

/** Yang dibaca satu pengguna, termasuk yang privat (PRD D43). Hanya untuk dilihat. */
export function Component() {
  const id = idIn(useParams().userId)
  return id ? <Page key={id} id={id} /> : <UserNotFound />
}

function Page({ id }: { id: number }) {
  usePageTitle(TAB_TITLE)
  const { data: user, error, isFetching, refetch } = useQuery(userQuery(id))
  if (isGone(error)) return <UserNotFound />
  return (
    <>
      <div className="mb-4">
        <BackLink to={usersPath}>Pengguna</BackLink>
      </div>
      {user ? (
        <>
          <Header user={user} />
          <Activity id={id} />
        </>
      ) : error ? (
        <LoadFailed
          title="Pengguna gagal dimuat"
          error={error}
          isFetching={isFetching}
          onRetry={() => void refetch()}
        />
      ) : (
        <SkeletonGroup label="Memuat pengguna…" className="flex items-center gap-4">
          <Skeleton className="size-14 rounded-full" />
          <div className="grid gap-2">
            <Skeleton className="h-7 w-44" />
            <Skeleton className="h-4 w-56" />
          </div>
        </SkeletonGroup>
      )}
    </>
  )
}

function Header({ user }: { user: User }) {
  const isMe = useCurrentUser().data?.id === user.id
  return (
    <header className="mb-6 flex items-center gap-4 md:mb-8">
      <Avatar className="size-14 text-lg">
        <AvatarFallback aria-hidden>{initials(user.display_name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight wrap-anywhere">{user.display_name}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          <span className="min-w-0 wrap-anywhere">{user.email}</span>
          <Badge variant="secondary">{ROLE_NAMES[user.role]}</Badge>
          {isMe && <span>Anda</span>}
        </p>
      </div>
    </header>
  )
}

const TABS = ['reading', 'shelves', 'annotations'] as const

function Activity({ id }: { id: number }) {
  const [search, setSearch] = useSearchParams()
  const tab = TABS.find((name) => name === search.get('tab')) ?? 'reading'
  return (
    <Tabs
      value={tab}
      // Tombol kembali browser membuka bagian sebelumnya, jadi tombol panah tidak langsung memilih.
      activationMode="manual"
      onValueChange={(next) =>
        setSearch(next === 'reading' ? {} : { tab: next }, {
          preventScrollReset: true,
        })
      }
      className="gap-4"
    >
      <TabsList className="w-full md:max-w-md">
        <TabsTrigger value="reading">Bacaan</TabsTrigger>
        <TabsTrigger value="shelves">Rak</TabsTrigger>
        <TabsTrigger value="annotations">Anotasi</TabsTrigger>
      </TabsList>
      {/* Isi yang tidak terbuka tidak dipasang, jadi juga tidak diminta ke server. */}
      <TabsContent value="reading">
        <Reading id={id} />
      </TabsContent>
      <TabsContent value="shelves">
        <Shelves id={id} />
      </TabsContent>
      <TabsContent value="annotations">
        <Annotations id={id} />
      </TabsContent>
    </Tabs>
  )
}

function Reading({ id }: { id: number }) {
  const query = useInfiniteQuery(userReadingQuery(id))
  return <UserBooks query={query} empty="Belum membaca buku apa pun." from={userPath(id)} />
}

function Shelves({ id }: { id: number }) {
  const { data: shelves, error, isFetching, refetch } = useQuery(userShelvesQuery(id))
  if (!shelves) {
    if (!error) return <RowsSkeleton label="Memuat rak…" cover={false} />
    return (
      <LoadFailed
        title="Rak gagal dimuat"
        error={error}
        isFetching={isFetching}
        onRetry={() => void refetch()}
      />
    )
  }
  if (shelves.length === 0) return <Nothing>Belum punya rak.</Nothing>
  return (
    <ul aria-label="Rak" className="max-w-3xl divide-y">
      {shelves.map((shelf) => (
        <li key={shelf.id}>
          <Link
            to={userShelfPath(id, shelf.id)}
            state={fromApp}
            className="group flex min-h-16 items-center gap-4 rounded-md py-3"
          >
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 font-semibold break-words group-hover:underline">
                {shelf.name}
              </span>
              <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                {shelf.book_count} buku <span aria-hidden>·</span>
                <Visibility isPublic={shelf.is_public} />
              </span>
            </span>
            <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

function Annotations({ id }: { id: number }) {
  const { data: books, error, isFetching, refetch } = useQuery(userAnnotatedBooksQuery(id))
  if (!books) {
    if (!error) return <RowsSkeleton label="Memuat anotasi…" />
    return (
      <LoadFailed
        title="Anotasi gagal dimuat"
        error={error}
        isFetching={isFetching}
        onRetry={() => void refetch()}
      />
    )
  }
  if (books.length === 0) return <Nothing>Belum ada anotasi.</Nothing>
  return <BookList books={books} pathOf={(bookId) => userAnnotationsPath(id, bookId)} />
}
