import { Link } from 'react-router'
import { adminNav } from '@/app/nav'
import { PageHeader } from '@/components/PageHeader'

/** Pintu masuk menu admin di mobile; di desktop tautannya langsung ada di sidebar. */
export function Component() {
  return (
    <>
      <PageHeader title="Kelola" description="Menu khusus admin." />
      <ul className="grid gap-3 sm:grid-cols-2">
        {adminNav.map(({ to, label, icon: Icon }) => (
          <li key={to}>
            <Link
              to={to}
              className="flex min-h-16 items-center gap-3 rounded-xl border border-line bg-surface px-4 font-medium hover:bg-hover"
            >
              <Icon aria-hidden className="size-5 text-accent" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
