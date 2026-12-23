import { useIsMutating } from '@tanstack/react-query'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { ApiError, errorMessage } from '@/api/errors'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FormError } from '@/components/FormError'
import { PasswordField } from '@/components/PasswordField'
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
import {
  lengthOf,
  NAME_MAX,
  PASSWORD_MAX,
  PASSWORD_MIN,
  serverFieldErrors,
} from '@/features/auth/account-fields'
import type { User } from '@/features/auth/current-user'
import { temporaryPassword } from './temporary-password'
import {
  savingUser,
  useCreateUser,
  useDeleteUser,
  useResetPassword,
  useUpdateUser,
} from './user-queries'

export type UserAction = 'edit' | 'reset' | 'delete'
export type UserTask = { type: 'create' } | { type: UserAction; user: User }

export default function UserDialog({
  task,
  myId,
  open,
  onOpenChange,
}: {
  task: UserTask
  myId?: number
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const saving = useIsMutating({ mutationKey: savingUser }) > 0
  const close = () => onOpenChange(false)
  if (task.type === 'delete') {
    return <DeleteUserDialog key={task.user.id} user={task.user} open={open} onClose={close} />
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        dismissible={!saving}
        // Klik di luar tidak boleh membuang isian atau kata sandi yang belum disalin.
        onInteractOutside={(event) => event.preventDefault()}
      >
        {task.type === 'create' && <CreateUserForm onClose={close} />}
        {task.type === 'edit' && (
          <EditUserForm user={task.user} isMe={task.user.id === myId} onClose={close} />
        )}
        {task.type === 'reset' && (
          <ResetPasswordForm user={task.user} isMe={task.user.id === myId} onClose={close} />
        )}
      </DialogContent>
    </Dialog>
  )
}

type Fields = Partial<Record<'email' | 'display_name' | 'role' | 'password', string>>

/** Tidak ada email otomatis, jadi admin yang menyampaikannya. */
interface Credentials {
  email: string
  password: string
}

function DialogForm({
  title,
  description,
  submitLabel,
  pending,
  errors,
  error,
  onSubmit,
  onClose,
  children,
}: {
  title: string
  description?: ReactNode
  submitLabel: string
  pending: boolean
  /** Objek baru setiap kali diperiksa; isian salah yang pertama difokuskan. */
  errors: Fields
  /** Masalah yang bukan milik satu isian. */
  error?: string | false
  onSubmit: (data: FormData) => void
  onClose: () => void
  children: ReactNode
}) {
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    const [first] = Object.keys(errors)
    if (first) form.current?.querySelector<HTMLInputElement>(`[name=${first}]`)?.focus()
  }, [errors])

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pending) onSubmit(new FormData(event.currentTarget))
  }
  return (
    <form ref={form} noValidate onSubmit={submit} className="flex min-h-0 flex-col">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <DialogBody>
        {children}
        <FormError>{error ?? false}</FormError>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={pending}>
          Batal
        </Button>
        <Button type="submit" loading={pending}>
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  )
}

const nameProblem = (name: string) =>
  lengthOf(name) > NAME_MAX ? `Nama paling panjang ${NAME_MAX} karakter.` : undefined

function passwordProblem(password: string): string | undefined {
  const length = lengthOf(password)
  if (length < PASSWORD_MIN) return `Pakai minimal ${PASSWORD_MIN} karakter.`
  if (length > PASSWORD_MAX) return `Pakai paling banyak ${PASSWORD_MAX} karakter.`
}

/** Hanya yang bermasalah. */
const problems = (fields: Fields): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([, problem]) => problem))

function CreateUserForm({ onClose }: { onClose: () => void }) {
  const create = useCreateUser()
  const [errors, setErrors] = useState<Fields>({})
  const [created, setCreated] = useState<Credentials | null>(null)
  if (created) {
    return <CredentialsStep title="Akun dibuat" credentials={created} onClose={onClose} />
  }

  function onSubmit(data: FormData) {
    const email = String(data.get('email')).trim()
    const display_name = String(data.get('display_name')).trim()
    const password = String(data.get('password'))
    const next = problems({
      email: !email
        ? 'Isi email pengguna.'
        : /^\S+@\S+$/.test(email)
          ? undefined
          : 'Tulis email lengkap, mis. nama@contoh.com.',
      display_name: nameProblem(display_name),
      password: passwordProblem(password),
    })
    setErrors(next)
    if (Object.keys(next).length > 0) {
      create.reset()
      return
    }
    create.mutate(
      {
        email,
        password,
        role: data.get('role') === 'admin' ? 'admin' : 'reader',
        ...(display_name && { display_name }),
      },
      {
        onSuccess: (user) => setCreated({ email: user.email, password }),
        onError: (error) => {
          const duplicate = error instanceof ApiError && error.code === 'duplicate'
          setErrors(duplicate ? { email: 'Email ini sudah punya akun.' } : serverFieldErrors(error))
        },
      },
    )
  }

  return (
    <DialogForm
      title="Tambah pengguna"
      description="Tidak ada email otomatis. Anda yang menyampaikan data masuknya."
      submitLabel="Buat akun"
      pending={create.isPending}
      errors={errors}
      error={create.isError && Object.keys(errors).length === 0 && errorMessage(create.error)}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <TextField
        label="Email"
        name="email"
        type="email"
        autoComplete="off"
        autoCapitalize="none"
        error={errors.email}
      />
      <TextField
        label="Nama tampilan"
        name="display_name"
        autoComplete="off"
        hint="Bila kosong, dipakai bagian depan emailnya."
        error={errors.display_name}
      />
      <TemporaryPasswordField error={errors.password} />
      <RoleField defaultValue="reader" />
    </DialogForm>
  )
}

function EditUserForm({ user, isMe, onClose }: { user: User; isMe: boolean; onClose: () => void }) {
  const update = useUpdateUser(user.id)
  const [errors, setErrors] = useState<Fields>({})
  const [role, setRole] = useState(user.role)
  const isLastAdmin = update.error instanceof ApiError && update.error.code === 'last_admin'

  function onSubmit(data: FormData) {
    const display_name = String(data.get('display_name')).trim()
    const next = problems({
      display_name: display_name ? nameProblem(display_name) : 'Nama tidak boleh kosong.',
    })
    setErrors(next)
    if (next.display_name) {
      update.reset()
      return
    }
    // Hanya yang diubah: admin lain bisa saja baru mengganti yang satunya.
    const change = {
      ...(display_name !== user.display_name && { display_name }),
      ...(role !== user.role && { role }),
    }
    if (Object.keys(change).length === 0) {
      onClose()
      return
    }
    update.mutate(change, {
      onSuccess: onClose,
      onError: (error) => setErrors(serverFieldErrors(error)),
    })
  }

  return (
    <DialogForm
      title="Ubah pengguna"
      description={user.email}
      submitLabel="Simpan"
      pending={update.isPending}
      errors={errors}
      error={
        isLastAdmin
          ? `${isMe ? 'Anda' : user.display_name} satu-satunya admin. Jadikan orang lain admin dulu, baru ganti peran ini.`
          : update.isError && Object.keys(errors).length === 0 && errorMessage(update.error)
      }
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <TextField
        label="Nama tampilan"
        name="display_name"
        autoComplete="off"
        defaultValue={user.display_name}
        error={errors.display_name}
      />
      <RoleField
        defaultValue={user.role}
        onChange={(next) => {
          setRole(next)
          update.reset()
        }}
        warning={
          isMe && user.role === 'admin' && role === 'reader' && !isLastAdmin
            ? 'Setelah disimpan, Anda tidak bisa lagi mengelola buku dan pengguna.'
            : undefined
        }
      />
    </DialogForm>
  )
}

function ResetPasswordForm({
  user,
  isMe,
  onClose,
}: {
  user: User
  isMe: boolean
  onClose: () => void
}) {
  const reset = useResetPassword(user.id)
  const [errors, setErrors] = useState<Fields>({})
  const [done, setDone] = useState<Credentials | null>(null)
  if (done) {
    return <CredentialsStep title="Kata sandi diganti" credentials={done} onClose={onClose} />
  }

  function onSubmit(data: FormData) {
    const password = String(data.get('password'))
    const next = problems({ password: passwordProblem(password) })
    setErrors(next)
    if (next.password) {
      reset.reset()
      return
    }
    reset.mutate(password, {
      // Untuk akun sendiri halaman login langsung terbuka.
      onSuccess: () => (isMe ? onClose() : setDone({ email: user.email, password })),
      onError: (error) => setErrors(problems({ password: serverFieldErrors(error).new_password })),
    })
  }

  return (
    <DialogForm
      title="Atur ulang kata sandi"
      description={
        isMe
          ? 'Semua perangkat Anda, termasuk yang ini, harus masuk lagi dengan kata sandi baru.'
          : `Kata sandi lama ${user.display_name} tidak berlaku lagi, dan semua perangkatnya harus masuk ulang.`
      }
      submitLabel="Ganti kata sandi"
      pending={reset.isPending}
      errors={errors}
      error={reset.isError && !errors.password && errorMessage(reset.error)}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      {isMe ? (
        // Dipilih sendiri dan tidak ditampilkan lagi, jadi tidak diisi otomatis.
        <PasswordField
          label="Kata sandi baru"
          name="password"
          autoComplete="new-password"
          hint={errors.password ? undefined : `Minimal ${PASSWORD_MIN} karakter.`}
          error={errors.password}
        />
      ) : (
        <TemporaryPasswordField error={errors.password} />
      )}
    </DialogForm>
  )
}

/** Terlihat dan sudah terisi: admin memang harus membacanya untuk disampaikan. */
function TemporaryPasswordField({ error }: { error?: string }) {
  const [value, setValue] = useState(temporaryPassword)
  return (
    <TextField
      label="Kata sandi sementara"
      name="password"
      autoComplete="off"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      hint={error ? undefined : 'Setelah masuk, pengguna disarankan menggantinya.'}
      error={error}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      trailing={
        <Button
          variant="ghost"
          size="icon"
          className="text-muted-foreground"
          aria-label="Buat kata sandi lain"
          onClick={() => setValue(temporaryPassword())}
        >
          <RefreshCw aria-hidden />
        </Button>
      }
    />
  )
}

const ROLES: { value: User['role']; label: string; description: string }[] = [
  { value: 'reader', label: 'Pembaca', description: 'Membaca, menandai, dan membuat rak.' },
  { value: 'admin', label: 'Admin', description: 'Juga mengelola buku dan pengguna.' },
]

function RoleField({
  defaultValue,
  onChange,
  warning,
}: {
  defaultValue: User['role']
  onChange?: (role: User['role']) => void
  warning?: string
}) {
  const warningId = useId()
  return (
    <fieldset aria-describedby={warning && warningId}>
      <legend className="mb-1 text-sm font-medium">Peran</legend>
      {ROLES.map(({ value, label, description }) => (
        <label key={value} className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
          <input
            type="radio"
            name="role"
            value={value}
            defaultChecked={value === defaultValue}
            onChange={() => onChange?.(value)}
            className="mt-0.5 size-4 shrink-0 accent-primary"
          />
          <span className="text-sm">
            <span className="font-medium">{label}</span>
            <span className="block text-muted-foreground">{description}</span>
          </span>
        </label>
      ))}
      <p id={warningId} role="status" className="text-sm empty:hidden">
        {warning}
      </p>
    </fieldset>
  )
}

function CredentialsStep({
  title,
  credentials: { email, password },
  onClose,
}: {
  title: string
  credentials: Credentials
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const details = useRef<HTMLDListElement>(null)

  async function copy() {
    const text = `Agam Bookshelf: ${window.location.origin}\nEmail: ${email}\nKata sandi: ${password}`
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // Tidak diizinkan browser: pilihkan teksnya supaya bisa disalin sendiri.
      if (details.current) window.getSelection()?.selectAllChildren(details.current)
      toast.error('Browser menolak menyalin. Teksnya sudah dipilih, salin secara manual.')
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          Sampaikan data masuk ini langsung ke pengguna. Kata sandinya tidak bisa dilihat lagi
          setelah ditutup.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <dl ref={details} className="grid gap-3 rounded-xl bg-secondary p-4 text-sm select-text">
          <div>
            <dt className="text-muted-foreground">Email</dt>
            <dd className="font-medium break-all">{email}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Kata sandi</dt>
            <dd className="font-mono text-base font-medium break-all">{password}</dd>
          </div>
        </dl>
        <p role="status" className="sr-only">
          {copied && 'Data masuk tersalin'}
        </p>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Selesai
        </Button>
        {/* Formulir yang tadi difokuskan sudah hilang. */}
        <Button autoFocus onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? 'Tersalin' : 'Salin data masuk'}
        </Button>
      </DialogFooter>
    </>
  )
}

function DeleteUserDialog({
  user,
  open,
  onClose,
}: {
  user: User
  open: boolean
  onClose: () => void
}) {
  const deleteUser = useDeleteUser(user.id)
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      destructive
      title={`Hapus ${user.display_name}?`}
      confirmLabel="Hapus pengguna"
      description={
        <>
          Akun <span className="font-medium break-all text-foreground">{user.email}</span> dihapus
          permanen beserta semua progres baca, rak, bookmark, highlight, dan catatannya, termasuk
          yang publik dan dilihat pembaca lain.
        </>
      }
      onConfirm={async () => {
        await deleteUser()
        toast.success('Pengguna dihapus')
      }}
    />
  )
}
