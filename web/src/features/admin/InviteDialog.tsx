import { Check, Copy, Share2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { errorMessage } from '@/api/errors'
import { INVITE_PATH } from '@/app/session'
import { DialogForm } from '@/components/DialogForm'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { lengthOf } from '@/features/auth/account-fields'
import { useCreateInvitation, type NewInvitation } from './invitation-queries'
import { formatDate } from '@/lib/format-date'

const LABEL_MAX = 50

/** Pasang ulang (`key`) untuk setiap undangan baru. */
export default function InviteDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const create = useCreateInvitation()
  const [invitation, setInvitation] = useState<NewInvitation | null>(null)
  const [errors, setErrors] = useState<{ label?: string }>({})
  const close = () => onOpenChange(false)

  function onSubmit(data: FormData) {
    const label = String(data.get('label')).trim()
    const tooLong = lengthOf(label) > LABEL_MAX
    setErrors(tooLong ? { label: `Paling panjang ${LABEL_MAX} karakter.` } : {})
    if (!tooLong) create.mutate(label, { onSuccess: setInvitation })
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !create.isPending && close()}>
      <DialogContent
        dismissible={!create.isPending}
        // Klik di luar tidak boleh membuang link yang belum disalin.
        onInteractOutside={(event) => event.preventDefault()}
      >
        {invitation ? (
          <LinkStep invitation={invitation} onClose={close} />
        ) : (
          <DialogForm
            title="Undang pembaca"
            description="Yang membuka linknya mengisi email, nama, dan kata sandinya sendiri, lalu langsung bisa membaca."
            submitLabel="Buat link"
            pending={create.isPending}
            errors={errors}
            error={create.isError && errorMessage(create.error)}
            onSubmit={onSubmit}
            onClose={close}
          >
            <TextField
              label="Untuk siapa"
              name="label"
              autoComplete="off"
              hint="Boleh kosong. Hanya catatan untuk admin."
              error={errors.label}
            />
          </DialogForm>
        )}
      </DialogContent>
    </Dialog>
  )
}

function LinkStep({ invitation, onClose }: { invitation: NewInvitation; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const box = useRef<HTMLParagraphElement>(null)
  const link = `${window.location.origin}${INVITE_PATH}#${invitation.token}`
  const until = formatDate(invitation.expires_at)
  const canShare = typeof navigator.share === 'function'

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      // Tidak diizinkan browser: pilihkan teksnya supaya bisa disalin sendiri.
      if (box.current) window.getSelection()?.selectAllChildren(box.current)
      toast.error('Browser menolak menyalin. Linknya sudah dipilih, salin secara manual.')
    }
  }
  async function share() {
    try {
      await navigator.share({
        text: `Anda diundang ke Agam Bookshelf. Buat akun lewat link ini, berlaku sampai ${until}:\n${link}`,
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      toast.error('Belum bisa dibagikan. Salin saja linknya.')
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Link undangan siap</DialogTitle>
        <DialogDescription>
          Kirim hanya ke orang yang Anda undang. Link ini untuk satu akun, berlaku sampai {until},
          dan tidak bisa dilihat lagi setelah ditutup.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <p
          ref={box}
          className="rounded-xl bg-secondary p-4 font-mono text-sm break-all select-text"
        >
          {link}
        </p>
        <p role="status" className="sr-only">
          {copied && 'Link tersalin'}
        </p>
      </DialogBody>
      <DialogFooter>
        <Button variant={canShare ? 'ghost' : 'outline'} onClick={onClose}>
          Selesai
        </Button>
        {/* Formulir yang tadi difokuskan sudah hilang. */}
        <Button
          variant={canShare ? 'outline' : 'default'}
          autoFocus={!canShare}
          onClick={() => void copy()}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? 'Tersalin' : 'Salin link'}
        </Button>
        {canShare && (
          <Button autoFocus onClick={() => void share()}>
            <Share2 aria-hidden />
            Bagikan
          </Button>
        )}
      </DialogFooter>
    </>
  )
}
