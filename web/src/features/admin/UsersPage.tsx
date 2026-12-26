import { useQuery } from '@tanstack/react-query'
import { Ellipsis, Link as LinkIcon, UserPlus } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { errorMessage } from '@/api/errors'
import { deferMenu } from '@/components/deferred'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser, type User } from '@/features/auth/current-user'
import { ROLE_NAMES } from '@/features/auth/roles'
import { fromApp } from '@/lib/came-from-app'
import { initials } from '@/lib/initials'
import { cn } from '@/lib/utils'
import { formatDate } from './format-date'
import { InvitationList } from './InvitationList'
import { userPath } from './paths'
import type { UserAction, UserTask } from './UserDialog'
import { usersQuery } from './user-queries'

/** Tidak dibutuhkan untuk tampilan pertama, jadi dimuat setelahnya. */
const loadDialog = () => import('./UserDialog')
const UserDialog = lazy(loadDialog)
const loadInvite = () => import('./InviteDialog')
const InviteDialog = lazy(loadInvite)

const UserActions = deferMenu(async () => (await import('./UserActions')).UserActions, {
  className: 'w-52',
  align: 'end',
})

const HIGHLIGHT_MS = 2500

const ROLE_ORDER: Record<User['role'], number> = { admin: 1, contributor: 2, reader: 3 }

/** Anda, admin lain, kontributor, lalu pembaca; masing-masing menurut nama. */
const inOrder = (users: User[], myId?: number) => {
  const rank = (user: User) => (user.id === myId ? 0 : ROLE_ORDER[user.role])
  return users.toSorted(
    (a, b) => rank(a) - rank(b) || a.display_name.localeCompare(b.display_name, 'id'),
  )
}

export function Component() {
  const me = useCurrentUser().data
  // Isinya dipertahankan selama animasi menutup.
  const [task, setTask] = useState<{ number: number; value: UserTask } | null>(null)
  const [open, setOpen] = useState(false)
  const [invite, setInvite] = useState({ number: 0, open: false })
  const [shown, setShown] = useState<number | null>(null)
  useEffect(() => {
    // Gagal di sini tidak apa-apa: dicoba lagi saat dibuka.
    loadDialog().catch(() => {})
    loadInvite().catch(() => {})
  }, [])
  useEffect(() => {
    if (shown === null) return
    const timer = setTimeout(() => setShown(null), HIGHLIGHT_MS)
    return () => clearTimeout(timer)
  }, [shown])
  function start(value: UserTask) {
    setTask((old) => ({ number: (old?.number ?? 0) + 1, value }))
    setOpen(true)
  }

  return (
    <>
      <PageHeader
        title="Pengguna"
        actions={
          <>
            <Button
              variant="outline"
              className="rounded-full"
              onClick={() => start({ type: 'create' })}
            >
              <UserPlus aria-hidden />
              Tambah pengguna
            </Button>
            <Button
              className="rounded-full"
              onClick={() => setInvite(({ number }) => ({ number: number + 1, open: true }))}
            >
              <LinkIcon aria-hidden />
              Undang
            </Button>
          </>
        }
      />
      <InvitationList />
      <UserList myId={me?.id} shown={shown} onAction={(type, user) => start({ type, user })} />
      {invite.number > 0 && (
        <Suspense>
          <InviteDialog
            key={invite.number}
            open={invite.open}
            onOpenChange={(next) => setInvite((old) => ({ ...old, open: next }))}
          />
        </Suspense>
      )}
      {task && (
        <Suspense>
          <UserDialog
            key={task.number}
            task={task.value}
            myId={me?.id}
            open={open}
            onOpenChange={setOpen}
            onShow={setShown}
          />
        </Suspense>
      )}
    </>
  )
}

function UserList({
  myId,
  shown,
  onAction,
}: {
  myId?: number
  shown: number | null
  onAction: (type: UserAction, user: User) => void
}) {
  const { data: users, error, isFetching, refetch } = useQuery(usersQuery)
  return (
    <>
      {users ? (
        <ul aria-label="Pengguna" className="divide-y border-y">
          {inOrder(users, myId).map((user) => (
            <UserRow
              key={user.id}
              user={user}
              isMe={user.id === myId}
              isShown={user.id === shown}
              onAction={onAction}
            />
          ))}
        </ul>
      ) : (
        !error && (
          <SkeletonGroup label="Memuat pengguna…" className="divide-y border-y">
            {[0, 1, 2].map((index) => (
              <div key={index} className="flex h-16 items-center gap-3">
                <Skeleton className="size-10 rounded-full" />
                <div>
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="mt-2 h-3 w-44" />
                </div>
              </div>
            ))}
          </SkeletonGroup>
        )
      )}
      {error && (
        <div className="mt-6 grid justify-items-start gap-3 text-sm">
          <p role="alert">Daftar pengguna gagal dimuat. {errorMessage(error)}</p>
          <Button
            variant="secondary"
            className="rounded-full"
            loading={isFetching}
            onClick={() => void refetch()}
          >
            Coba lagi
          </Button>
        </div>
      )}
    </>
  )
}

function UserRow({
  user,
  isMe,
  isShown,
  onAction,
}: {
  user: User
  isMe: boolean
  /** Baru dibuat: gulir ke sini dan sorot sebentar. */
  isShown: boolean
  onAction: (type: UserAction, user: User) => void
}) {
  const row = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (!isShown) return
    row.current?.scrollIntoView({ block: 'center' })
    row.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [isShown])
  return (
    <li
      ref={row}
      className={cn(
        'group relative flex min-h-16 items-center gap-3 py-1.5 transition-colors duration-700',
        isShown && 'bg-primary-soft duration-0',
      )}
    >
      <Avatar size="lg">
        <AvatarFallback aria-hidden>{initials(user.display_name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1 text-sm">
        <p className="flex items-center gap-2">
          {/* Seluruh baris membuka halaman pengguna, kecuali tombol ⋯. */}
          <Link
            to={userPath(user.id)}
            state={fromApp}
            title={user.display_name}
            className="min-w-0 truncate text-base font-semibold outline-none group-hover:underline after:absolute after:inset-0 after:rounded-md after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring md:text-sm"
          >
            <span>{user.display_name}</span>
          </Link>
          {isMe && <span className="shrink-0 text-muted-foreground">Anda</span>}
          {user.role !== 'reader' && <Badge variant="secondary">{ROLE_NAMES[user.role]}</Badge>}
        </p>
        <p className="text-muted-foreground md:flex md:gap-2">
          <span className="block truncate">{user.email}</span>
          {user.password_change_suggested && (
            <span className="block shrink-0 text-xs md:text-sm md:before:mr-2 md:before:content-['·']">
              Sandi sementara
            </span>
          )}
        </p>
      </div>
      <p className="shrink-0 text-sm text-muted-foreground max-md:hidden">
        Bergabung {formatDate(user.created_at)}
      </p>
      <UserActions user={user} isMe={isMe} onAction={onAction}>
        <Button
          variant="ghost"
          size="icon"
          className="relative rounded-full"
          aria-label={`Tindakan untuk ${user.display_name}`}
        >
          <Ellipsis aria-hidden />
        </Button>
      </UserActions>
    </li>
  )
}
