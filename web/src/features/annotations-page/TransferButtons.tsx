import { Download, Upload } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Button } from '@/components/ui/button'

const loadExport = () => import('./ExportDialog')
const loadImport = () => import('./ImportDialog')
const ExportDialog = lazy(loadExport)
const ImportDialog = lazy(loadImport)

/**
 * Tombol Export dan Import beserta dialognya. `bookId`: buku yang diekspor, dan yang diharapkan
 * dari berkas import. Tanpa itu hanya Import: satu berkas selalu tentang satu buku.
 */
export function TransferButtons({
  bookId,
  canExport = true,
}: {
  bookId?: number
  canExport?: boolean
}) {
  const [open, setOpen] = useState<'export' | 'import' | null>(null)
  /** Setiap kali dibuka, dialognya mulai dari awal. */
  const [visit, setVisit] = useState({ export: 0, import: 0 })
  function show(dialog: 'export' | 'import') {
    setVisit((old) => ({ ...old, [dialog]: old[dialog] + 1 }))
    setOpen(dialog)
  }
  const close = () => setOpen(null)
  return (
    <>
      {canExport && bookId !== undefined && (
        <Button variant="secondary" className="rounded-full" onClick={() => show('export')}>
          <Download aria-hidden />
          Export
        </Button>
      )}
      <Button variant="secondary" className="rounded-full" onClick={() => show('import')}>
        <Upload aria-hidden />
        Import
      </Button>
      <Suspense>
        {visit.export > 0 && bookId !== undefined && (
          <ExportDialog
            key={`export-${visit.export}`}
            open={open === 'export'}
            onClose={close}
            bookId={bookId}
          />
        )}
        {visit.import > 0 && (
          <ImportDialog
            key={`import-${visit.import}`}
            open={open === 'import'}
            onClose={close}
            bookId={bookId}
          />
        )}
      </Suspense>
    </>
  )
}
