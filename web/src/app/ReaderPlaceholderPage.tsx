import { Link } from 'react-router'
import { buttonClass } from '@/components/button-styles'
import { PagePlaceholder } from '@/components/PagePlaceholder'

export function Component() {
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-2xl p-4 pt-8 outline-none">
      <PagePlaceholder title="Baca" description="Pembaca PDF." ticket="AB-031" />
      <Link to="/" className={`mt-4 ${buttonClass('secondary')}`}>
        Kembali ke katalog
      </Link>
    </main>
  )
}
