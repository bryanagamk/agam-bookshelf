import { clsx, type ClassValue } from 'clsx'
import { createTailwindMerge } from 'tailwind-merge'
import { classGroupConfig } from './class-groups'

const merge = createTailwindMerge(classGroupConfig)

/** Menggabungkan kelas Tailwind; kelas yang ditulis belakangan menang bila bertabrakan. */
export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs))
}
