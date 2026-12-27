import type { ReactNode } from 'react'
import { usePageTitle } from '@/lib/use-page-title'

/** Kerangka halaman di luar AppShell: masuk dan undangan. */
export function AuthPage({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children?: ReactNode
}) {
  usePageTitle(title)
  return (
    <main
      id="main"
      tabIndex={-1}
      className="flex min-h-dvh flex-col items-center bg-background px-4 pt-[max(3rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] outline-none md:justify-center md:bg-sidebar md:pt-8"
    >
      <div className="w-full max-w-sm md:max-w-md md:rounded-2xl md:bg-background md:p-10 md:shadow-sm">
        <p className="flex items-center gap-2.5 font-bold tracking-tight">
          <img src="/favicon.svg" alt="" className="size-7" />
          Agam Bookshelf
        </p>
        <h1 className="mt-8 text-2xl font-bold tracking-tight md:text-3xl">{title}</h1>
        {description && <p className="mt-1.5 text-muted-foreground">{description}</p>}
        {children}
      </div>
    </main>
  )
}
