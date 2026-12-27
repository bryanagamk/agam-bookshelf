import { CloudAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Notice } from '@/features/catalog/Notice'
import { refresh } from './library'

export function RetryButton({ user, size }: { user: number; size?: 'sm' }) {
  const [isBusy, setBusy] = useState(false)
  return (
    <Button
      variant={size ? 'ghost' : 'default'}
      size={size}
      className="shrink-0 rounded-full"
      loading={isBusy}
      onClick={() => {
        setBusy(true)
        // Bila gagal lagi, pesannya tetap tampil.
        void refresh(user)
          .catch(() => {})
          .then(() => setBusy(false))
      }}
    >
      Coba lagi
    </Button>
  )
}

/** Gagal dibaca bukan berarti kosong, jadi jangan menyuruh menyimpan bukunya lagi. */
export function Unreadable({
  user,
  page = false,
  children,
}: {
  user: number
  /** Mengganti seluruh halaman, termasuk judulnya. */
  page?: boolean
  children?: ReactNode
}) {
  const Frame = page ? StatusMessage : Notice
  return (
    <Frame
      icon={CloudAlert}
      title="Buku offline tidak bisa dibaca"
      description="Penyimpanan perangkat ini sedang tidak menjawab. Bila masih gagal, tutup aplikasi lalu buka lagi."
    >
      <div className="flex flex-wrap justify-center gap-2">
        <RetryButton user={user} />
        {children}
      </div>
    </Frame>
  )
}
