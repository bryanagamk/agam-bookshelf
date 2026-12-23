import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState, type SubmitEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { returnPath, startSession, type LoginState } from '@/app/session'
import { PasswordField } from '@/components/PasswordField'
import { TextField } from '@/components/TextField'
import { Button } from '@/components/ui/button'
import { usePageTitle } from '@/lib/use-page-title'
import type { User } from './current-user'
import { resetPasswordSuggestion } from './password-suggestion'
import { formatCountdown, useCountdown } from './use-countdown'

interface FieldErrors {
  email?: string
  password?: string
}

/** Di luar AppShell. Akun hanya dibuat admin, jadi tidak ada pendaftaran atau reset mandiri. */
export function Component() {
  usePageTitle('Masuk')
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const form = useRef<HTMLFormElement>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const lock = useCountdown()
  const locked = lock.secondsLeft > 0

  const { search } = location
  const enter = useCallback(
    (user: User) => {
      startSession(queryClient, user)
      void navigate(returnPath(search), { replace: true })
    },
    [navigate, queryClient, search],
  )

  // Sudah masuk (mis. membuka bookmark /login): langsung teruskan.
  useEffect(() => {
    const controller = new AbortController()
    api
      .GET('/api/auth/me', { signal: controller.signal })
      .then(({ data }) => data && !controller.signal.aborted && enter(data))
      .catch(() => {}) // formulir tetap bisa dipakai
    return () => controller.abort()
  }, [enter])

  const login = useMutation({
    mutationFn: (body: { email: string; password: string }) =>
      unwrap(api.POST('/api/auth/login', { body })),
    onSuccess: ({ user }) => {
      resetPasswordSuggestion()
      enter(user)
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return
      if (error.code === 'rate_limited' && error.retryAfterSeconds)
        lock.start(error.retryAfterSeconds)
      if (error.code === 'invalid_credentials') focusField('password')
    },
  })

  function focusField(name: keyof FieldErrors) {
    form.current?.querySelector<HTMLInputElement>(`[name=${name}]`)?.focus()
  }

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    // Enter di dalam isian tetap mengirim formulir walau tombolnya sedang menahan klik.
    if (login.isPending || locked) return
    // Dibaca dari formulir, bukan state: pengisi otomatis tidak selalu memicu onChange.
    const data = new FormData(event.currentTarget)
    const email = String(data.get('email')).trim()
    const password = String(data.get('password'))
    const errors: FieldErrors = {}
    if (!email) errors.email = 'Isi email Anda.'
    else if (!/^\S+@\S+$/.test(email)) errors.email = 'Tulis email lengkap, mis. nama@contoh.com.'
    if (!password) errors.password = 'Isi kata sandi Anda.'
    setFieldErrors(errors)
    if (errors.email || errors.password) {
      login.reset()
      focusField(errors.email ? 'email' : 'password')
      return
    }
    login.mutate({ email, password })
  }

  const expired = (location.state as LoginState | null)?.expired
  return (
    <main
      id="main"
      tabIndex={-1}
      className="flex min-h-dvh flex-col items-center bg-background px-4 pt-[max(3rem,env(safe-area-inset-top))] pb-8 outline-none md:justify-center md:bg-sidebar md:pt-8"
    >
      <div className="w-full max-w-sm md:max-w-md md:rounded-2xl md:bg-background md:p-10 md:shadow-sm">
        <p className="flex items-center gap-2.5 font-bold tracking-tight">
          <img src="/favicon.svg" alt="" className="size-7" />
          Agam Bookshelf
        </p>
        <h1 className="mt-8 text-2xl font-bold tracking-tight md:text-3xl">Masuk</h1>
        {expired && (
          <p className="mt-1.5 text-muted-foreground">
            Sesi Anda sudah berakhir. Masuk lagi untuk melanjutkan.
          </p>
        )}

        <form ref={form} noValidate onSubmit={onSubmit} className="mt-6 grid gap-5">
          <TextField
            label="Email"
            name="email"
            type="email"
            autoComplete="username"
            autoFocus
            error={fieldErrors.email}
          />
          <PasswordField
            label="Kata sandi"
            name="password"
            autoComplete="current-password"
            maxLength={128}
            error={fieldErrors.password}
          />
          <LoginError error={login.error} lockedUntil={locked ? lock.until : 0} />
          <Button
            type="submit"
            size="lg"
            className="w-full rounded-full tabular-nums aria-disabled:not-aria-busy:cursor-default aria-disabled:not-aria-busy:opacity-60"
            loading={login.isPending}
            aria-disabled={locked || login.isPending || undefined}
          >
            {locked ? `Coba lagi dalam ${formatCountdown(lock.secondsLeft)}` : 'Masuk'}
          </Button>
        </form>

        <p className="mt-6 text-sm text-muted-foreground">
          Belum punya akun atau lupa kata sandi? Hubungi admin perpustakaan Anda.
        </p>
      </div>
    </main>
  )
}

function LoginError({ error, lockedUntil }: { error: Error | null; lockedUntil: number }) {
  const limited = error instanceof ApiError && error.code === 'rate_limited'
  let message = ''
  if (lockedUntil) {
    // Jam, bukan sisa waktu: region alert akan dibacakan ulang setiap kali teksnya berubah.
    const time = new Date(lockedUntil).toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    })
    message = `Terlalu banyak percobaan masuk. Coba lagi setelah pukul ${time}.`
  } else if (limited) {
    message = error.retryAfterSeconds ? '' : 'Terlalu banyak percobaan masuk. Coba lagi nanti.'
  } else if (error instanceof ApiError && error.code === 'invalid_credentials') {
    message = 'Email atau kata sandi salah.'
  } else if (error) {
    message = errorMessage(error)
  }
  return (
    <p role="alert" className="text-sm text-destructive empty:hidden">
      {message}
    </p>
  )
}
