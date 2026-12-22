import { useState, type ReactNode } from 'react'
import { errorMessage } from '@/api/errors'
import { Button } from './Button'
import { Modal } from './Modal'

interface ConfirmDialogProps {
  open: boolean
  onClose: () => void
  /** Boleh async: dialog menunggu, menutup bila sukses, atau tetap terbuka menampilkan error. */
  onConfirm: () => unknown
  title: string
  description?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  /** Untuk aksi yang tidak bisa dibatalkan. */
  destructive?: boolean
  /** Mis. selama user belum mengetik judul buku. */
  confirmDisabled?: boolean
  children?: ReactNode
}

export function ConfirmDialog({ open, ...props }: ConfirmDialogProps) {
  // Dipasang ulang setiap dibuka, sehingga error percobaan sebelumnya tidak terbawa.
  return open ? <OpenConfirmDialog {...props} /> : null
}

function OpenConfirmDialog({
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Batal',
  destructive = false,
  confirmDisabled = false,
  children,
}: Omit<ConfirmDialogProps, 'open'>) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function confirm() {
    setPending(true)
    setError(null)
    try {
      await onConfirm()
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  return (
    <Modal
      open
      role="alertdialog"
      size="sm"
      title={title}
      description={description}
      onClose={onClose}
      dismissible={!pending}
      footer={
        <>
          {/* Fokus awal di Batal: Enter tanpa sengaja tidak menjalankan aksi. */}
          <Button
            variant="secondary"
            data-autofocus={children ? undefined : ''}
            disabled={pending}
            onClick={onClose}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? 'danger' : 'primary'}
            loading={pending}
            disabled={confirmDisabled}
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
      <p role="alert" className="text-sm text-danger empty:hidden">
        {error}
      </p>
    </Modal>
  )
}
