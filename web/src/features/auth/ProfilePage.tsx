import { useMutation } from '@tanstack/react-query'
import { lazy, Suspense, useRef, useState, type SubmitEvent } from 'react'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { FormError } from '@/components/FormError'
import { PageHeader } from '@/components/PageHeader'
import { PasswordField } from '@/components/PasswordField'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { useSavedIds } from '@/features/offline/saved'
import { reloadPage } from '@/lib/reload'
import { lengthOf, NAME_MAX, PASSWORD_MAX, PASSWORD_MIN, serverFieldErrors } from './account-fields'
import { useCurrentUser, type User } from './current-user'
import { InstallSection } from './InstallSection'
import { Section } from './ProfileSection'
import { formatCountdown, formatUntil, useCountdown } from './use-countdown'
import { useSetUser } from './use-set-user'

const OfflineSection = lazy(() =>
  import('@/features/offline/OfflineSection').then(
    ({ OfflineSection }) => ({ default: OfflineSection }),
    () => ({ default: OfflineSectionFailure }),
  ),
)

/** Tanpa pesan, buku yang tersimpan tampak seperti hilang. */
function OfflineSectionFailure({ user }: { user: number }) {
  if (useSavedIds(user).size === 0) return null
  return (
    <Section
      id="buku-offline"
      title="Buku offline"
      description="Bagian ini gagal dimuat. Buku Anda tetap tersimpan di perangkat ini."
    >
      <Button variant="secondary" className="rounded-full" onClick={() => void reloadPage()}>
        Muat ulang
      </Button>
    </Section>
  )
}

export function Component() {
  const { data: user } = useCurrentUser()
  if (!user) return null // RequireUser sudah menjaminnya
  return (
    <>
      <PageHeader title="Profil" description={user.email} />
      <div className="max-w-4xl divide-y border-t">
        <Section
          id="data-diri"
          title="Data diri"
          description="Nama ini terlihat oleh pembaca lain di anotasi dan rak yang Anda buat publik."
        >
          <NameForm user={user} />
        </Section>
        <Section
          id="kata-sandi"
          title="Kata sandi"
          description={
            user.password_change_suggested
              ? 'Kata sandi Anda masih yang dibuatkan admin. Sebaiknya ganti dengan pilihan Anda sendiri.'
              : 'Setelah diganti, perangkat lain yang memakai akun ini harus masuk lagi.'
          }
        >
          <PasswordForm user={user} />
        </Section>
        <Suspense>
          <OfflineSection user={user.id} />
        </Suspense>
        <InstallSection />
      </div>
    </>
  )
}

function NameForm({ user }: { user: User }) {
  const setUser = useSetUser(user)
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? user.display_name
  const name = value.trim()
  const save = useMutation({
    mutationFn: (display_name: string) =>
      unwrap(api.PATCH('/api/auth/me', { body: { display_name } })),
    onSuccess: async (updated) => {
      await setUser(() => updated)
      // Yang diketik selagi menyimpan tidak ikut hilang.
      setDraft((now) => (now?.trim() === updated.display_name ? null : now))
      toast.success('Nama tampilan disimpan')
    },
  })

  let problem = ''
  if (!name) problem = 'Nama tidak boleh kosong.'
  else if (lengthOf(name) > NAME_MAX) problem = `Nama paling panjang ${NAME_MAX} karakter.`
  const serverError = serverFieldErrors(save.error).display_name
  const canSave = !problem && name !== user.display_name

  return (
    <form
      noValidate
      className="grid max-w-md gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave && !save.isPending) save.mutate(name)
      }}
    >
      <TextField
        label="Nama tampilan"
        name="display_name"
        autoComplete="name"
        value={value}
        onChange={(event) => {
          setDraft(event.target.value)
          save.reset()
        }}
        error={problem || serverError}
      />
      <FormError>{save.isError && !serverError && errorMessage(save.error)}</FormError>
      <Button
        type="submit"
        className="justify-self-start rounded-full aria-disabled:not-aria-busy:cursor-default aria-disabled:not-aria-busy:opacity-50"
        loading={save.isPending}
        // Bukan `disabled`: tombol yang baru ditekan akan kehilangan fokus keyboard.
        aria-disabled={!canSave || save.isPending || undefined}
      >
        Simpan nama
      </Button>
    </form>
  )
}

const isLimited = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code === 'rate_limited'

interface PasswordErrors {
  current_password?: string
  new_password?: string
}

function PasswordForm({ user }: { user: User }) {
  const setUser = useSetUser(user)
  const form = useRef<HTMLFormElement>(null)
  const [errors, setErrors] = useState<PasswordErrors>({})
  // Terlalu sering salah: server menolak semua percobaan sebentar, tetapi user tetap masuk.
  const lock = useCountdown()
  const locked = lock.secondsLeft > 0

  function show(next: PasswordErrors) {
    setErrors(next)
    const first = next.current_password ? 'current_password' : next.new_password && 'new_password'
    if (first) form.current?.querySelector<HTMLInputElement>(`[name=${first}]`)?.focus()
  }

  const change = useMutation({
    gcTime: 0, // kata sandinya tidak boleh tertinggal di cache
    mutationFn: (body: { current_password: string; new_password: string }) =>
      unwrap(api.PATCH('/api/auth/me/password', { body })),
    onSuccess: async () => {
      form.current?.reset()
      toast.success('Kata sandi diganti')
      await setUser((old) => ({ ...old, password_change_suggested: false }))
    },
    onError: (error) => {
      if (isLimited(error) && error.retryAfterSeconds) lock.start(error.retryAfterSeconds)
      const fields = serverFieldErrors(error)
      show({
        current_password: fields.current_password && 'Kata sandi saat ini salah.',
        new_password: fields.new_password,
      })
    },
  })

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (change.isPending || locked) return
    const data = new FormData(event.currentTarget)
    const current_password = String(data.get('current_password'))
    const new_password = String(data.get('new_password'))
    const length = lengthOf(new_password)
    const next: PasswordErrors = {}
    if (!current_password) next.current_password = 'Isi kata sandi saat ini.'
    if (length < PASSWORD_MIN) next.new_password = `Pakai minimal ${PASSWORD_MIN} karakter.`
    else if (length > PASSWORD_MAX)
      next.new_password = `Pakai paling banyak ${PASSWORD_MAX} karakter.`
    else if (new_password === current_password)
      next.new_password = 'Kata sandi baru masih sama dengan yang lama.'
    show(next)
    if (next.current_password || next.new_password) change.reset()
    else change.mutate({ current_password, new_password })
  }

  return (
    <form ref={form} noValidate className="grid max-w-md gap-5" onSubmit={onSubmit}>
      {/* Supaya pengelola kata sandi tahu akun mana yang diperbarui. */}
      <input hidden readOnly name="username" autoComplete="username" value={user.email} />
      <PasswordField
        label="Kata sandi saat ini"
        name="current_password"
        autoComplete="current-password"
        error={errors.current_password}
      />
      <PasswordField
        label="Kata sandi baru"
        name="new_password"
        autoComplete="new-password"
        hint={errors.new_password ? undefined : `Minimal ${PASSWORD_MIN} karakter.`}
        error={errors.new_password}
      />
      <FormError>
        {locked
          ? `Kata sandi lama terlalu sering salah. Coba lagi setelah pukul ${formatUntil(lock.until)}.`
          : change.isError &&
            !errors.current_password &&
            !errors.new_password &&
            // Waktu tunggunya sudah lewat: pesannya tidak berlaku lagi.
            !(isLimited(change.error) && change.error.retryAfterSeconds) &&
            errorMessage(change.error)}
      </FormError>
      <Button
        type="submit"
        className="justify-self-start rounded-full tabular-nums aria-disabled:not-aria-busy:cursor-default aria-disabled:not-aria-busy:opacity-50"
        loading={change.isPending}
        aria-disabled={locked || change.isPending || undefined}
      >
        {locked ? `Coba lagi dalam ${formatCountdown(lock.secondsLeft)}` : 'Ganti kata sandi'}
      </Button>
    </form>
  )
}
