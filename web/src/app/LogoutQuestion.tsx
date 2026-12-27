import { useState } from 'react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import type { Losses } from '@/features/auth/use-logout'

export function LogoutQuestion({
  losses,
  onAnswer,
}: {
  losses: Losses | null
  onAnswer: (leave: boolean) => void
}) {
  // Tulisannya tetap ada selagi dialognya menghilang.
  const [last, setLast] = useState<Losses>({ changes: 0, drafts: 0, books: 0 })
  if (losses && losses !== last) setLast(losses)
  const { changes, drafts, books } = losses ?? last
  const unsent = [
    changes > 0 && `${changes} perubahan yang belum terkirim`,
    drafts > 0 && `${drafts} draf catatan yang belum disimpan`,
  ].filter(Boolean)
  const isLosing = unsent.length > 0
  return (
    <ConfirmDialog
      open={losses !== null}
      onClose={() => onAnswer(false)}
      onConfirm={() => onAnswer(true)}
      destructive={isLosing}
      title={isLosing ? 'Keluar dan kehilangan yang belum terkirim?' : 'Keluar dari akun ini?'}
      description={
        <>
          {isLosing && <p>Ada {unsent.join(' dan ')}. Bila keluar sekarang, semuanya hilang.</p>}
          {books > 0 && (
            <p className={isLosing ? 'mt-2' : undefined}>
              {books} buku offline {isLosing && 'juga '}dihapus dari perangkat ini. Anda bisa menyimpannya lagi
              setelah masuk.
            </p>
          )}
        </>
      }
      confirmLabel={isLosing ? 'Tetap keluar' : 'Keluar'}
    />
  )
}
