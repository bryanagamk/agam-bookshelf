import type { ReactNode } from 'react'
import { usePageTitle } from '@/lib/use-page-title'

/** Judul halaman (h1) sekaligus judul tab browser. Satu per halaman. */
export function PageHeader({
  title,
  tabTitle = title,
  description,
  actions,
}: {
  title: string
  /** Judul tab browser, bila `title` tidak boleh tertinggal di riwayat browser. */
  tabTitle?: string
  description?: ReactNode
  actions?: ReactNode
}) {
  usePageTitle(tabTitle)
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 md:mb-8">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight break-words md:text-3xl">{title}</h1>
        {description && <p className="mt-1.5 text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  )
}
