import { CloudAlert, Globe, Lock, UserX } from 'lucide-react'
import { Link } from 'react-router'
import { errorMessage } from '@/api/errors'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Notice } from '@/features/catalog/Notice'
import { usersPath } from '../paths'

/** Judul tab semua halaman di folder ini: nama rak dan judul buku tidak ikut ke riwayat browser. */
export const TAB_TITLE = 'Aktivitas pengguna'

export function UserNotFound() {
  return (
    <StatusMessage
      icon={UserX}
      title="Pengguna tidak ditemukan"
      description="Akun ini mungkin sudah dihapus."
    >
      <Button asChild className="rounded-full">
        <Link to={usersPath}>Lihat semua pengguna</Link>
      </Button>
    </StatusMessage>
  )
}

export function LoadFailed(props: {
  title: string
  error: unknown
  isFetching: boolean
  onRetry: () => void
}) {
  return (
    <Notice icon={CloudAlert} title={props.title} description={errorMessage(props.error)}>
      <Button className="rounded-full" loading={props.isFetching} onClick={props.onRetry}>
        Coba lagi
      </Button>
    </Notice>
  )
}

export function Visibility({ isPublic }: { isPublic: boolean }) {
  const Icon = isPublic ? Globe : Lock
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <Icon aria-hidden className="size-3.5" />
      {isPublic ? 'Publik' : 'Privat'}
    </span>
  )
}

/** Untuk daftar buku; `cover` salah untuk daftar rak. */
export function RowsSkeleton({ label, cover = true }: { label: string; cover?: boolean }) {
  return (
    <SkeletonGroup label={label} className="max-w-3xl divide-y">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-center gap-4 py-4">
          {cover && <Skeleton className="h-18 w-12 rounded-sm" />}
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-4 w-3/5 max-w-72" />
            <Skeleton className="h-3 w-2/5 max-w-44" />
          </div>
        </div>
      ))}
    </SkeletonGroup>
  )
}

export const Nothing = ({ children }: { children: string }) => (
  <p className="py-6 text-muted-foreground">{children}</p>
)
