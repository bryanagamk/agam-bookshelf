import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router'
import { adminNav } from '@/app/nav'
import { PageHeader } from '@/components/PageHeader'

/** Pintu masuk menu admin di mobile; di desktop tautannya langsung ada di sidebar. */
export function Component() {
  return (
    <>
      <PageHeader title="Kelola" description="Menu khusus admin." />
      <ul className="max-w-2xl divide-y overflow-hidden rounded-2xl border bg-card">
        {adminNav.map(({ to, label, description, icon: Icon }) => (
          <li key={to}>
            <Link
              to={to}
              className="flex items-center gap-4 p-4 -outline-offset-2 transition-colors hover:bg-accent"
            >
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary-soft-foreground">
                <Icon aria-hidden className="size-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{label}</span>
                <span className="block text-sm text-muted-foreground">{description}</span>
              </span>
              <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
