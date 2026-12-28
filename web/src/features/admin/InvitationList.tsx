import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { errorMessage } from '@/api/errors'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/lib/format-date'
import { invitationsQuery, useWithdrawInvitation, type Invitation } from './invitation-queries'

const nameOf = ({ label }: Invitation) => label || 'Tanpa catatan'

/** Tidak tampil bila tidak ada undangan yang terbuka. */
export function InvitationList() {
  const { data: invitations, error } = useQuery(invitationsQuery)
  const withdraw = useWithdrawInvitation()
  // Isinya dipertahankan selama animasi menutup.
  const [chosen, setChosen] = useState<Invitation | null>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      {error && (
        <p role="alert" className="mb-6 text-sm">
          Daftar undangan gagal dimuat. {errorMessage(error)}
        </p>
      )}
      {invitations && invitations.length > 0 && (
        <section aria-labelledby="undangan" className="mb-8">
          <h2 id="undangan" className="mb-2 text-sm font-semibold">
            Undangan yang belum dipakai
          </h2>
          <ul aria-labelledby="undangan" className="divide-y border-y">
            {invitations.map((invitation) => (
              <li key={invitation.id} className="flex min-h-14 items-center gap-3 py-2">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium break-words">{nameOf(invitation)}</p>
                  <p className="text-muted-foreground">
                    Berlaku sampai {formatDate(invitation.expires_at)}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  aria-label={`Batalkan undangan ${nameOf(invitation)}`}
                  onClick={() => {
                    setChosen(invitation)
                    setOpen(true)
                  }}
                >
                  Batalkan
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        destructive
        title="Batalkan undangan ini?"
        description={
          chosen && `Link untuk “${nameOf(chosen)}” langsung tidak bisa dipakai lagi.`
        }
        confirmLabel="Batalkan undangan"
        cancelLabel="Kembali"
        onConfirm={async () => {
          if (!chosen) return
          await withdraw(chosen.id)
          toast.success('Undangan tidak berlaku lagi')
        }}
      />
    </>
  )
}
