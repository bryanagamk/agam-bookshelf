import { useIsMutating, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, RefreshCw, Share2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { useBeforeUnload, useBlocker, useLocation, useNavigate } from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import { LOGIN_PATH, loginPath, type LoginState } from '@/app/session'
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
import { cn } from '@/lib/utils'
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

/** Tidak ada email otomatis, jadi admin yang menyampaikannya. Hanya ada di dialog ini. */
interface Credentials {
  title: string
  user: User
  password: string
}

/** Pasang ulang (`key`) untuk setiap tugas baru. */
export default function UserDialog({
  task,
  myId,
  open,
  onOpenChange,
  onShow,
}: {
  task: UserTask
  myId?: number
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Setelah dialog tertutup: tunjukkan pengguna yang data masuknya baru dibuat. */
  onShow: (userId: number) => void
}) {
  const saving = useIsMutating({ mutationKey: savingUser }) > 0
  const [credentials, setCredentials] = useState<Credentials | null>(null)
  const [delivered, setDelivered] = useState(false)
  const [refused, setRefused] = useState(false)
  const atRisk = open && credentials !== null && !delivered
  const close = () => onOpenChange(false)
  // Sesi yang habis tetap boleh membuka halaman login.
  const blocker = useBlocker(
    ({ nextLocation }) => (saving || atRisk) && nextLocation.pathname !== LOGIN_PATH,
  )
  const warned = refused || blocker.state === 'blocked'
  function requestClose() {
    if (atRisk && !warned) setRefused(true)
    else close()
  }

  useBeforeUnload((event) => {
    if (saving || atRisk) event.preventDefault()
  })

  if (task.type === 'delete') {
    return <DeleteUserDialog user={task.user} open={open} onClose={close} />
  }
  const isMe = task.type !== 'create' && task.user.id === myId
  return (
    <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
      <DialogContent
        dismissible={!saving}
        // Klik di luar tidak boleh membuang isian atau kata sandi yang belum disalin.
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => {
          if (!credentials) return
          event.preventDefault()
          onShow(credentials.user.id)
        }}
      >
        {credentials ? (
          <CredentialsStep
            credentials={credentials}
            warned={warned && !delivered}
            onDelivered={() => setDelivered(true)}
            onClose={requestClose}
          />
        ) : task.type === 'create' ? (
          <CreateUserForm onDone={setCredentials} onClose={close} />
        ) : task.type === 'edit' ? (
          <EditUserForm user={task.user} isMe={isMe} onClose={close} />
        ) : isMe ? (
          <ResetOwnPasswordForm user={task.user} onClose={close} />
        ) : (
          <ResetPasswordForm user={task.user} onDone={setCredentials} onClose={close} />
        )}
      </DialogContent>
    </Dialog>
  )
}

const INCOMPLETE_EMAIL = 'Tulis email lengkap, mis. nama@contoh.com.'

type Fields = Partial<Record<'email' | 'display_name' | 'role' | 'password', string>>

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

interface CredentialsFormProps {
  onDone: (credentials: Credentials) => void
  onClose: () => void
}

function CreateUserForm({ onDone, onClose }: CredentialsFormProps) {
  const create = useCreateUser()
  const [errors, setErrors] = useState<Fields>({})

  function onSubmit(data: FormData) {
    const email = String(data.get('email')).trim()
    const display_name = String(data.get('display_name')).trim()
    const password = String(data.get('password'))
    const next = problems({
      email: !email
        ? 'Isi email pengguna.'
        : /^\S+@\S+$/.test(email)
          ? undefined
          : INCOMPLETE_EMAIL,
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
        onSuccess: (user) => onDone({ title: 'Akun dibuat', user, password }),
        onError: (error) => {
          const fields: Fields = serverFieldErrors(error)
          if (error instanceof ApiError && error.code === 'duplicate')
            fields.email = 'Email ini sudah punya akun.'
          else if (fields.email) fields.email = INCOMPLETE_EMAIL
          setErrors(fields)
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

function useResetForm(user: User, onSuccess: (password: string) => unknown) {
  const reset = useResetPassword(user.id)
  const [errors, setErrors] = useState<Fields>({})
  return {
    errors,
    submitLabel: 'Ganti kata sandi',
    title: 'Atur ulang kata sandi',
    pending: reset.isPending,
    error: reset.isError && !errors.password && errorMessage(reset.error),
    onSubmit: (data: FormData) => {
      const password = String(data.get('password'))
      const next = problems({ password: passwordProblem(password) })
      setErrors(next)
      reset.reset()
      if (next.password) return
      reset.mutate(password, {
        onSuccess: () => onSuccess(password),
        onError: (error) =>
          setErrors(problems({ password: serverFieldErrors(error).new_password })),
      })
    },
  }
}

function ResetPasswordForm({ user, onDone, onClose }: CredentialsFormProps & { user: User }) {
  const form = useResetForm(user, (password) =>
    onDone({ title: 'Kata sandi diganti', user, password }),
  )
  return (
    <DialogForm
      {...form}
      description={`Kata sandi lama ${user.display_name} tidak berlaku lagi, dan semua perangkatnya harus masuk ulang.`}
      onClose={onClose}
    >
      <TemporaryPasswordField error={form.errors.password} />
    </DialogForm>
  )
}

/** Server mencabut semua sesinya, termasuk yang ini. Kata sandinya dipilih sendiri. */
function ResetOwnPasswordForm({ user, onClose }: { user: User; onClose: () => void }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const form = useResetForm(user, async () => {
    const state: LoginState = { passwordChanged: true }
    await navigate(loginPath(location), { replace: true, state })
    client.clear()
  })
  return (
    <DialogForm
      {...form}
      description="Semua perangkat Anda, termasuk yang ini, harus masuk lagi dengan kata sandi baru."
      onClose={onClose}
    >
      <PasswordField
        label="Kata sandi baru"
        name="password"
        autoComplete="new-password"
        hint={form.errors.password ? undefined : `Minimal ${PASSWORD_MIN} karakter.`}
        error={form.errors.password}
      />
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
  credentials: { title, user, password },
  warned,
  onDelivered,
  onClose,
}: {
  credentials: Credentials
  /** Hampir ditutup padahal belum disalin. */
  warned: boolean
  onDelivered: () => void
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const details = useRef<HTMLDListElement>(null)
  const address = window.location.origin
  const text = `Agam Bookshelf: ${address}\nEmail: ${user.email}\nKata sandi: ${password}`
  const canShare = typeof navigator.share === 'function'

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      onDelivered()
    } catch {
      // Tidak diizinkan browser: pilihkan teksnya supaya bisa disalin sendiri.
      if (details.current) window.getSelection()?.selectAllChildren(details.current)
      toast.error('Browser menolak menyalin. Teksnya sudah dipilih, salin secara manual.')
    }
  }
  async function share() {
    try {
      await navigator.share({ text })
      onDelivered()
    } catch (error) {
      // Dibatalkan user: belum terkirim ke siapa pun.
      if (error instanceof Error && error.name === 'AbortError') return
      toast.error('Belum bisa dibagikan. Salin saja data masuknya.')
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          Sampaikan data masuk ini langsung ke {user.display_name}. Kata sandinya tidak bisa dilihat
          lagi setelah ditutup.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <dl
          ref={details}
          onCopy={onDelivered}
          className="grid gap-3 rounded-xl bg-secondary p-4 text-sm select-text"
        >
          <Credential label="Alamat">{address}</Credential>
          <Credential label="Email">{user.email}</Credential>
          <Credential label="Kata sandi" className="font-mono text-base">
            {password}
          </Credential>
        </dl>
        <p role="status" className="sr-only">
          {copied && 'Data masuk tersalin'}
        </p>
        <FormError>{warned && 'Data masuk ini belum disalin atau dibagikan.'}</FormError>
      </DialogBody>
      <DialogFooter>
        <Button variant={canShare ? 'ghost' : 'outline'} onClick={onClose}>
          {warned ? 'Tutup saja' : 'Selesai'}
        </Button>
        {/* Formulir yang tadi difokuskan sudah hilang. */}
        <Button
          variant={canShare ? 'outline' : 'default'}
          autoFocus={!canShare}
          onClick={() => void copy()}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? 'Tersalin' : canShare ? 'Salin' : 'Salin data masuk'}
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

function Credential(props: { label: string; className?: string; children: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd className={cn('font-medium break-all', props.className)}>{props.children}</dd>
    </div>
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
