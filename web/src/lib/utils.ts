import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** Menggabungkan kelas Tailwind; kelas yang ditulis belakangan menang bila bertabrakan. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
