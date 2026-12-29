import { Download, Upload } from 'lucide-react'
import { useState } from 'react'
import { deferDialog } from '@/components/deferred-dialog'
import { Button } from '@/components/ui/button'

const ExportDialog = deferDialog(() => import('./ExportDialog'))
const ImportDialog = deferDialog(() => import('./ImportDialog'))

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
      {canExport && bookId !== undefined && (
        <ExportDialog
          key={`export-${visit.export}`}
          open={open === 'export'}
          onClose={close}
          bookId={bookId}
        />
      )}
      <ImportDialog
        key={`import-${visit.import}`}
        open={open === 'import'}
        onClose={close}
        bookId={bookId}
      />
    </>
  )
}
