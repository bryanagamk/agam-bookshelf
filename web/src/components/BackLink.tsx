import { ChevronLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { cameFromApp } from '@/lib/came-from-app'

/**
 * Kembali ke halaman asal lengkap dengan filter dan posisi gulirnya, bila tautan pembukanya memakai
 * `state={fromApp}`. Bila tidak (tautan dibagikan, tab baru), ke `to`.
 */
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate()
  const { state } = useLocation()
  return (
    <Button asChild variant="ghost" className="-ml-3 px-3">
      <Link
        to={to}
        onClick={(event) => {
          const newTab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
          if (newTab || !cameFromApp(state)) return
          event.preventDefault()
          void navigate(-1)
        }}
      >
        <ChevronLeft aria-hidden />
        {children}
      </Link>
    </Button>
  )
}
