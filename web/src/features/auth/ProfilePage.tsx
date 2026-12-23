import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { PageHeader } from '@/components/PageHeader'
import { PasswordField } from '@/components/PasswordField'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { currentUserQuery, useCurrentUser, type User } from './current-user'

const NAME_MAX = 50
const PASSWORD_MIN = 8
const PASSWORD_MAX = 128
/** Server menghitung karakter Unicode, bukan unit UTF-16 (emoji = 1). */
const lengthOf = (text: string) => [...text].length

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
      </div>
    </>
  )
}

function Section(props: { id: string; title: string; description: string; children: ReactNode }) {
  return (
    <section
      id={props.id}
      aria-labelledby={`${props.id}-judul`}
      className="grid scroll-mt-16 gap-x-12 gap-y-5 py-8 md:scroll-mt-0 lg:grid-cols-[17rem_minmax(0,1fr)]"
    >
      <div>
        <h2 id={`${props.id}-judul`} className="font-semibold">
          {props.title}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{props.description}</p>
      </div>
      {props.children}
    </section>
  )
}

/** Pesan server per isian (`422 validation_failed`). */
function serverFieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || error.code !== 'validation_failed') return {}
  const fields = error.details?.fields
  return typeof fields === 'object' && fields !== null ? (fields as Record<string, string>) : {}
}

function FormError({ children }: { children: string | false }) {
  return (
    <p role="alert" className="text-sm text-destructive empty:hidden">
      {children}
    </p>
  )
}

/** Request `getMe` yang masih berjalan tidak boleh menimpa hasil perubahan ini. */
function useSetUser({ id }: User) {
  const queryClient = useQueryClient()
  return async (update: (user: User) => User) => {
    const checking = queryClient.isFetching(currentUserQuery) > 0
    await queryClient.cancelQueries(currentUserQuery)
    const old = queryClient.getQueryData(currentUserQuery.queryKey)
    const next = old && update(old)
    const sameUser = old?.id === id && next?.id === id
    if (sameUser) queryClient.setQueryData(currentUserQuery.queryKey, next)
    // Pengecekan identitas yang dibatalkan di atas tetap harus terjadi.
    if (checking || !sameUser) await queryClient.invalidateQueries(currentUserQuery)
  }
}

function NameForm({ user }: { user: User }) {
  const setUser = useSetUser(user)
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? user.display_name
  const name = value.trim()
  const save = useMutation({
    mutationFn: (display_name: string) => unwrap(api.PATCH('/api/auth/me', { body: { display_name } })),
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

interface PasswordErrors {
  current_password?: string
  new_password?: string
}

function PasswordForm({ user }: { user: User }) {
  const setUser = useSetUser(user)
  const form = useRef<HTMLFormElement>(null)
  const [errors, setErrors] = useState<PasswordErrors>({})

  function show(next: PasswordErrors) {
    setErrors(next)
    const first = next.current_password ? 'current_password' : next.new_password && 'new_password'
    if (first) form.current?.querySelector<HTMLInputElement>(`[name=${first}]`)?.focus()
  }

  const change = useMutation({
    mutationFn: (body: { current_password: string; new_password: string }) =>
      unwrap(api.PATCH('/api/auth/me/password', { body })),
    onSuccess: async () => {
      form.current?.reset()
      toast.success('Kata sandi diganti')
      await setUser((old) => ({ ...old, password_change_suggested: false }))
    },
    onError: (error) => {
      const fields = serverFieldErrors(error)
      show({
        current_password: fields.current_password && 'Kata sandi saat ini salah.',
        new_password: fields.new_password,
      })
    },
  })

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (change.isPending) return
    const data = new FormData(event.currentTarget)
    const current_password = String(data.get('current_password'))
    const new_password = String(data.get('new_password'))
    const length = lengthOf(new_password)
    const next: PasswordErrors = {}
    if (!current_password) next.current_password = 'Isi kata sandi saat ini.'
    if (length < PASSWORD_MIN) next.new_password = `Pakai minimal ${PASSWORD_MIN} karakter.`
    else if (length > PASSWORD_MAX) next.new_password = `Pakai paling banyak ${PASSWORD_MAX} karakter.`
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
        {change.isError &&
          !errors.current_password &&
          !errors.new_password &&
          errorMessage(change.error)}
      </FormError>
      <Button type="submit" className="justify-self-start rounded-full" loading={change.isPending}>
        Ganti kata sandi
      </Button>
    </form>
  )
}
