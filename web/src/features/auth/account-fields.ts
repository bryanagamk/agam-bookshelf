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
