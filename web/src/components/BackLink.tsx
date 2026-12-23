import { ChevronLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { cameFromApp, originOf } from '@/lib/came-from-app'

/**
 * Kembali ke halaman asal lengkap dengan filter dan posisi gulirnya, bila tautan pembukanya memakai
 * `state={fromApp}`, atau `openedFrom(to)`. Bila tidak (tautan dibagikan, tab baru), ke `to`.
 */
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate()
  const { state } = useLocation()
  const canGoBack = cameFromApp(state) && (originOf(state) ?? to) === to
  return (
    <Button asChild variant="ghost" className="-ml-3 max-w-full px-3">
      <Link
        to={to}
        onClick={(event) => {
          const newTab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
          if (newTab || !canGoBack) return
          event.preventDefault()
          void navigate(-1)
        }}
      >
        <ChevronLeft aria-hidden />
        <span className="truncate">{children}</span>
      </Link>
    </Button>
  )
}
