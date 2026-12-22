import { PagePlaceholder } from '@/components/PagePlaceholder'

/** Di luar AppShell. AB-024: setelah login, arahkan ke `returnPath(location.search)`. */
export function Component() {
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-md p-4 pt-[max(4rem,env(safe-area-inset-top))] outline-none">
      <PagePlaceholder
        title="Masuk"
        description="Masuk untuk membuka perpustakaan."
        ticket="AB-024"
      />
    </main>
  )
}
