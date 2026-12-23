import { useInfiniteQuery, useIsMutating } from '@tanstack/react-query'
import { Ellipsis, KeyRound, Pencil, Trash2, UserPlus } from 'lucide-react'
import { useState } from 'react'
import { errorMessage } from '@/api/errors'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useCurrentUser, type User } from '@/features/auth/current-user'
import { initials } from '@/lib/initials'
import { useLoadMore } from '@/lib/use-load-more'
import { CreateUserForm, DeleteUserDialog, EditUserForm, ResetPasswordForm } from './UserDialogs'
import { savingUser, usersQuery } from './user-queries'

type Action = 'edit' | 'reset' | 'delete'
type Task = { type: 'create' } | { type: Action; user: User }

const ROLE = { admin: 'Admin', reader: 'Pembaca' }
const date = new Intl.DateTimeFormat('id', { day: 'numeric', month: 'short', year: 'numeric' })

export function Component() {
  const me = useCurrentUser().data
  // Isinya dipertahankan selama animasi menutup.
  const [task, setTask] = useState<Task>({ type: 'create' })
  const [open, setOpen] = useState(false)
  const saving = useIsMutating({ mutationKey: savingUser }) > 0
  const close = () => setOpen(false)
  function start(next: Task) {
    setTask(next)
    setOpen(true)
  }

  return (
    <>
      <PageHeader
        title="Pengguna"
        actions={
          <Button className="rounded-full" onClick={() => start({ type: 'create' })}>
            <UserPlus aria-hidden />
            Tambah pengguna
          </Button>
        }
      />
      <UserList myId={me?.id} onAction={(type, user) => start({ type, user })} />
      {task.type === 'delete' ? (
        <DeleteUserDialog key={task.user.id} user={task.user} open={open} onClose={close} />
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            dismissible={!saving}
            // Klik di luar tidak boleh membuang isian atau kata sandi yang belum disalin.
            onInteractOutside={(event) => event.preventDefault()}
          >
            {task.type === 'create' && <CreateUserForm onClose={close} />}
            {task.type === 'edit' && (
              <EditUserForm user={task.user} isMe={task.user.id === me?.id} onClose={close} />
            )}
            {task.type === 'reset' && <ResetPasswordForm user={task.user} onClose={close} />}
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

function UserList({
  myId,
  onAction,
}: {
  myId?: number
  onAction: (type: Action, user: User) => void
}) {
  const query = useInfiniteQuery(usersQuery)
  const { data, error, isFetching, hasNextPage } = query
  const sentinel = useLoadMore(
    hasNextPage && !isFetching && !error,
    () => void query.fetchNextPage(),
  )
  const users = data?.pages.flatMap((page) => page.items) ?? []

  return (
    <>
      {users.length > 0 && (
        <Table className="table-fixed">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-0">Nama</TableHead>
              <TableHead className="w-32 max-md:hidden">Peran</TableHead>
              <TableHead className="w-40 max-md:hidden">Bergabung</TableHead>
              <TableHead className="w-14 pr-0">
                <span className="sr-only">Tindakan</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((user) => (
              <UserRow key={user.id} user={user} isMe={user.id === myId} onAction={onAction} />
            ))}
          </TableBody>
        </Table>
      )}
      {error ? (
        <div className="mt-6 grid justify-items-start gap-3 text-sm">
          <p role="alert">Daftar pengguna gagal dimuat. {errorMessage(error)}</p>
          <Button
            variant="secondary"
            className="rounded-full"
            loading={isFetching}
            onClick={() =>
              void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())
            }
          >
            Coba lagi
          </Button>
        </div>
      ) : (
        (!data || hasNextPage) && (
          <div ref={sentinel}>
            <SkeletonGroup label="Memuat pengguna…" className="divide-y">
              {[0, 1, 2].map((index) => (
                <div key={index} className="flex items-center gap-3 py-3">
                  <Skeleton className="size-10 rounded-full" />
                  <div>
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="mt-2 h-3 w-44" />
                  </div>
                </div>
              ))}
            </SkeletonGroup>
          </div>
        )
      )}
    </>
  )
}

function UserRow({
  user,
  isMe,
  onAction,
}: {
  user: User
  isMe: boolean
  onAction: (type: Action, user: User) => void
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell className="pl-0 whitespace-normal">
        <div className="flex items-center gap-3">
          <Avatar size="lg">
            <AvatarFallback aria-hidden>{initials(user.display_name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="font-semibold break-words">
              {user.display_name}
              {isMe && <span className="font-normal text-muted-foreground"> (Anda)</span>}
            </p>
            <p className="break-all text-muted-foreground">{user.email}</p>
            <p className="text-muted-foreground md:hidden">{ROLE[user.role]}</p>
            {user.password_change_suggested && (
              <p className="text-muted-foreground">Masih memakai kata sandi sementara</p>
            )}
          </div>
        </div>
      </TableCell>
      <TableCell className="max-md:hidden">{ROLE[user.role]}</TableCell>
      <TableCell className="text-muted-foreground max-md:hidden">
        {date.format(new Date(user.created_at))}
      </TableCell>
      <TableCell className="pr-0 text-right">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="rounded-full"
              aria-label={`Tindakan untuk ${user.display_name}`}
            >
              <Ellipsis aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-52">
            <DropdownMenuItem onSelect={() => onAction('edit', user)}>
              <Pencil aria-hidden />
              Ubah nama atau peran
            </DropdownMenuItem>
            {/* Untuk diri sendiri ada di Profil, tanpa memutus sesi yang sedang dipakai. */}
            {!isMe && (
              <>
                <DropdownMenuItem onSelect={() => onAction('reset', user)}>
                  <KeyRound aria-hidden />
                  Atur ulang kata sandi
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => onAction('delete', user)}>
                  <Trash2 aria-hidden />
                  Hapus pengguna…
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}
