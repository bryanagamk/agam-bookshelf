import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type SubmitEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import type { components } from '@/api/schema'
import { LOGIN_PATH } from '@/app/session'
import { FormError } from '@/components/FormError'
import { PasswordField } from '@/components/PasswordField'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { catalogPath } from '@/features/catalog/catalog-path'
import {
  accountProblems,
  INCOMPLETE_EMAIL,
  PASSWORD_MIN,
  serverFieldErrors,
  type AccountErrors,
} from './account-fields'
import { AuthPage } from './AuthPage'
import { startSession } from './current-user'

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404

/** `/invite#<token>`: token di belakang `#` tidak ikut terkirim saat halamannya diminta. */
export function Component() {
  const token = useLocation().hash.slice(1)
  // Undangan lain di tab yang sama mulai dari awal.
  return <Invitation key={token} token={token} />
}

function Invitation({ token }: { token: string }) {
  const [used, setUsed] = useState(false)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['invitation', token],
    enabled: token !== '',
    // Formulir yang sedang diisi tidak boleh hilang.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    gcTime: 0,
    networkMode: 'always',
    retry: false,
    queryFn: async ({ signal }) => {
      const [, me] = await Promise.all([
        unwrap(api.POST('/api/invitations/check', { body: { token }, signal })),
        api.GET('/api/auth/me', { signal }),
      ])
      return { signedInAs: me.data?.display_name }
    },
  })

  if (!token || used || isGone(error)) {
    return (
      <AuthPage
        title="Undangan tidak berlaku"
        description="Link undangan hanya bisa dipakai sekali dan ada masa berlakunya. Minta link baru ke admin perpustakaan Anda."
      >
        <Button asChild size="lg" variant="outline" className="mt-6 w-full rounded-full">
          <Link to={LOGIN_PATH}>Sudah punya akun? Masuk</Link>
        </Button>
      </AuthPage>
    )
  }
  if (error) {
    return (
      <AuthPage title="Undangan gagal dibuka" description={errorMessage(error)}>
        <Button
          size="lg"
          className="mt-6 w-full rounded-full"
          loading={isFetching}
          onClick={() => void refetch()}
        >
          Coba lagi
        </Button>
        <Button asChild size="lg" variant="outline" className="mt-3 w-full rounded-full">
          <Link to={LOGIN_PATH}>Sudah punya akun? Masuk</Link>
        </Button>
      </AuthPage>
    )
  }
  if (!data) {
    return (
      <AuthPage title="Buat akun">
        <SkeletonGroup label="Memeriksa undangan…" className="mt-6 grid gap-5">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-11 w-full" />
          ))}
        </SkeletonGroup>
      </AuthPage>
    )
  }
  if (data.signedInAs) {
    return (
      <AuthPage
        title="Anda sudah punya akun"
        description={`Browser ini sudah masuk sebagai ${data.signedInAs}. Undangan ini belum terpakai, jadi linknya masih bisa diteruskan ke orang yang dituju.`}
      >
        <Button asChild size="lg" className="mt-6 w-full rounded-full">
          <Link to={catalogPath} replace>
            Buka katalog
          </Link>
        </Button>
      </AuthPage>
    )
  }
  return <AccountForm token={token} onGone={() => setUsed(true)} />
}

function AccountForm({ token, onGone }: { token: string; onGone: () => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const form = useRef<HTMLFormElement>(null)
  const [errors, setErrors] = useState<AccountErrors>({})
  useEffect(() => {
    const [first] = Object.keys(errors)
    if (first) form.current?.querySelector<HTMLInputElement>(`[name=${first}]`)?.focus()
  }, [errors])

  const accept = useMutation({
    gcTime: 0, // kata sandinya tidak boleh tertinggal di cache
    networkMode: 'always',
    mutationFn: (body: components['schemas']['InvitationAccept']) =>
      unwrap(api.POST('/api/invitations/accept', { body })),
    onSuccess: ({ user }) => {
      startSession(queryClient, user)
      toast.success(`Selamat datang, ${user.display_name}`)
      void navigate('/', { replace: true })
    },
    onError: (error) => {
      if (isGone(error)) return onGone()
      const fields: AccountErrors = serverFieldErrors(error)
      if (error instanceof ApiError && error.code === 'duplicate')
        fields.email = 'Email ini sudah punya akun.'
      else if (fields.email) fields.email = INCOMPLETE_EMAIL
      setErrors(fields)
    },
  })

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (accept.isPending) return
    const data = new FormData(event.currentTarget)
    const account = {
      email: String(data.get('email')).trim(),
      display_name: String(data.get('display_name')).trim(),
      password: String(data.get('password')),
    }
    const next = accountProblems(account)
    if (!account.email) next.email = 'Isi email Anda.'
    if (!account.display_name) next.display_name = 'Isi nama Anda.'
    setErrors(next)
    if (Object.keys(next).length > 0) return accept.reset()
    accept.mutate({ token, ...account })
  }

  return (
    <AuthPage
      title="Buat akun"
      description="Anda diundang ke perpustakaan ini. Isi data Anda untuk mulai membaca."
    >
      <form ref={form} noValidate onSubmit={onSubmit} className="mt-6 grid gap-5">
        <TextField
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          autoFocus
          hint="Dipakai untuk masuk."
          error={errors.email}
        />
        <TextField
          label="Nama"
          name="display_name"
          autoComplete="name"
          hint="Terlihat oleh pembaca lain di anotasi dan rak publik Anda."
          error={errors.display_name}
        />
        <PasswordField
          label="Kata sandi"
          name="password"
          autoComplete="new-password"
          hint={errors.password ? undefined : `Minimal ${PASSWORD_MIN} karakter.`}
          error={errors.password}
        />
        <FormError>
          {accept.isError && Object.keys(errors).length === 0 && errorMessage(accept.error)}
        </FormError>
        <Button
          type="submit"
          size="lg"
          className="w-full rounded-full"
          loading={accept.isPending}
        >
          Buat akun
        </Button>
      </form>
      <p className="mt-6 text-sm text-muted-foreground">
        Sudah punya akun?{' '}
        <Link to={LOGIN_PATH} className="font-medium text-foreground underline underline-offset-4">
          Masuk
        </Link>
      </p>
    </AuthPage>
  )
}
