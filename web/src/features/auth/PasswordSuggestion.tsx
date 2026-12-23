import { X } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import { Button } from '@/components/ui/button'
import { dismissPasswordSuggestion, usePasswordSuggestion } from './password-suggestion'

/** Hanya saran: tidak menghalangi apa pun dan bisa ditutup. Di Profil formulirnya sudah terlihat. */
export function PasswordSuggestion() {
  const user = usePasswordSuggestion()
  const { pathname } = useLocation()
  if (!user || pathname === '/profile') return null
  return (
    <section
      aria-label="Saran keamanan"
      className="mb-6 flex items-start gap-1 rounded-xl bg-primary-soft py-1 pr-1 pl-4 text-primary-soft-foreground md:mb-8"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 text-sm">
        <p className="pt-2.5 sm:py-2.5">Kata sandi Anda masih yang dibuatkan admin.</p>
        <Link
          to="/profile#kata-sandi"
          className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4"
        >
          Ganti kata sandi
        </Link>
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="dense:size-11"
        aria-label="Tutup saran"
        onClick={() => {
          dismissPasswordSuggestion(user.id)
          // Tombol ini hilang; jangan jatuhkan fokus ke <body>.
          document.getElementById('main')?.focus({ preventScroll: true })
        }}
      >
        <X aria-hidden />
      </Button>
    </section>
  )
}
