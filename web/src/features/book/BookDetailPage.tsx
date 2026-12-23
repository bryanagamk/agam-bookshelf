import { BackLink } from '@/components/BackLink'
import { PagePlaceholder } from '@/components/PagePlaceholder'

export function Component() {
  return (
    <>
      <div className="mb-4 md:mb-6">
        <BackLink to="/">Katalog</BackLink>
      </div>
      <PagePlaceholder
        title="Detail buku"
        description="Informasi buku, progres baca, dan anotasi."
        ticket="AB-026"
      />
    </>
  )
}
