import { useState } from 'react'
import { ApiError, errorMessage } from '@/api/errors'
import { DialogForm } from '@/components/DialogForm'
import { TextField } from '@/components/TextField'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { lengthOf, serverFieldErrors } from '@/features/auth/account-fields'
import { useCreateShelf, useUpdateShelf } from './mutations'
import type { Shelf } from './queries'

/** Batas dari api/components/schemas/shelves.yaml. */
const NAME_MAX = 100

interface ShelfDialogProps {
  open: boolean
  onClose: () => void
}

/** Membuat rak baru, atau mengganti nama `shelf`. */
export default function ShelfDialog({
  open,
  onClose,
  shelf,
  onCreated,
}: ShelfDialogProps & { shelf?: Shelf; onCreated?: (shelf: Shelf) => void }) {
  const [pending, setPending] = useState(false)
  const form = { onClose, onPending: setPending }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dismissible={!pending} aria-describedby={undefined}>
        {shelf ? (
          <RenameForm {...form} shelf={shelf} />
        ) : (
          <CreateForm {...form} onCreated={onCreated} />
        )}
      </DialogContent>
    </Dialog>
  )
}

interface FormProps {
  onClose: () => void
  onPending: (pending: boolean) => void
}
type Errors = { name?: string }

function check(data: FormData): { name: string; errors: Errors } {
  const name = String(data.get('name')).trim()
  if (!name) return { name, errors: { name: 'Beri nama raknya.' } }
  if (lengthOf(name) > NAME_MAX)
    return { name, errors: { name: `Nama paling panjang ${NAME_MAX} karakter.` } }
  return { name, errors: {} }
}

const isDuplicate = (error: unknown) => error instanceof ApiError && error.code === 'duplicate'

/** Masalah nama ditulis di isiannya; yang lain di bawah formulir. */
const nameErrors = (error: unknown): Errors => {
  const name = isDuplicate(error)
    ? 'Anda sudah punya rak dengan nama ini.'
    : serverFieldErrors(error).name
  return name ? { name } : {}
}

function CreateForm({
  onClose,
  onPending,
  onCreated,
}: FormProps & { onCreated?: (shelf: Shelf) => void }) {
  const create = useCreateShelf()
  const [errors, setErrors] = useState<Errors>({})
  const [isPublic, setIsPublic] = useState(false)
  return (
    <DialogForm
      title="Rak baru"
      submitLabel="Buat rak"
      pending={create.isPending}
      errors={errors}
      error={create.isError && !errors.name && errorMessage(create.error)}
      onClose={onClose}
      onSubmit={(data) => {
        const { name, errors: problems } = check(data)
        setErrors(problems)
        create.reset()
        if (problems.name) return
        onPending(true)
        create.mutate(
          { name, is_public: isPublic },
          {
            onSuccess: (shelf) => {
              onClose()
              onCreated?.(shelf)
            },
            onError: (error) => setErrors(nameErrors(error)),
            onSettled: () => onPending(false),
          },
        )
      }}
    >
      <TextField label="Nama rak" name="name" autoComplete="off" error={errors.name} />
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4 text-sm">
        <span>
          <span className="font-medium">Publik</span>
          <span className="block text-muted-foreground">
            Pembaca lain bisa melihat isinya, tetapi tidak mengubahnya.
          </span>
        </span>
        <Switch aria-label="Publik" checked={isPublic} onCheckedChange={setIsPublic} />
      </label>
    </DialogForm>
  )
}

function RenameForm({ shelf, onClose, onPending }: FormProps & { shelf: Shelf }) {
  const update = useUpdateShelf(shelf)
  const [errors, setErrors] = useState<Errors>({})
  // Nama di halaman langsung berganti; isian ini tetap mulai dari nama semula.
  const [before] = useState(shelf.name)
  return (
    <DialogForm
      title="Ganti nama rak"
      submitLabel="Simpan"
      pending={update.isPending}
      errors={errors}
      error={update.isError && !errors.name && errorMessage(update.error)}
      onClose={onClose}
      onSubmit={(data) => {
        const { name, errors: problems } = check(data)
        setErrors(problems)
        update.reset()
        if (problems.name) return
        if (name === before) return onClose()
        onPending(true)
        update.mutate(
          { name },
          {
            onSuccess: onClose,
            onError: (error) => setErrors(nameErrors(error)),
            onSettled: () => onPending(false),
          },
        )
      }}
    >
      <TextField
        label="Nama rak"
        name="name"
        autoComplete="off"
        defaultValue={before}
        error={errors.name}
      />
    </DialogForm>
  )
}
