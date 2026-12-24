import { ApiError } from '@/api/errors'

/** Batas dari api/components/schemas/users.yaml. */
export const NAME_MAX = 50
export const PASSWORD_MIN = 8
export const PASSWORD_MAX = 128
/** Server menghitung karakter Unicode, bukan unit UTF-16 (emoji = 1). */
export const lengthOf = (text: string) => [...text].length

/** Pesan server per isian (`422 validation_failed`). */
export function serverFieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || error.code !== 'validation_failed') return {}
  const fields = error.details?.fields
  return typeof fields === 'object' && fields !== null ? (fields as Record<string, string>) : {}
}

export type AccountErrors = Partial<Record<'email' | 'display_name' | 'password', string>>

export const INCOMPLETE_EMAIL = 'Tulis email lengkap, mis. nama@contoh.com.'

export const nameProblem = (name: string) =>
  lengthOf(name) > NAME_MAX ? `Nama paling panjang ${NAME_MAX} karakter.` : undefined

export function passwordProblem(password: string): string | undefined {
  const length = lengthOf(password)
  if (length < PASSWORD_MIN) return `Pakai minimal ${PASSWORD_MIN} karakter.`
  if (length > PASSWORD_MAX) return `Pakai paling banyak ${PASSWORD_MAX} karakter.`
}

/** Hanya yang bermasalah. */
export const problems = (fields: AccountErrors): AccountErrors =>
  Object.fromEntries(Object.entries(fields).filter(([, problem]) => problem))

export const accountProblems = (account: Record<keyof AccountErrors, string>): AccountErrors =>
  problems({
    email: /^\S+@\S+$/.test(account.email) ? undefined : INCOMPLETE_EMAIL,
    display_name: nameProblem(account.display_name),
    password: passwordProblem(account.password),
  })
