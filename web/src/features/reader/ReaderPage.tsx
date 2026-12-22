import { ArrowLeft } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useParams } from 'react-router'
import { PdfReader } from './PdfReader'

/** Reads the book's file. Resuming at and syncing the reading position is AB-031. */
export function Component() {
  const bookId = encodeURIComponent(useParams().bookId ?? '')
  useEffect(() => {
    document.title = 'Baca buku · Agam Bookshelf'
  }, [])
  return (
    <main id="main" tabIndex={-1} className="h-dvh outline-none">
      <h1 className="sr-only">Baca buku</h1>
      <PdfReader
        src={`/api/books/${bookId}/file`}
        toolbarStart={
          <Link
            to={`/books/${bookId}`}
            className="agam-button"
            aria-label="Kembali ke detail buku"
            title="Kembali ke detail buku"
          >
            <ArrowLeft size={20} aria-hidden="true" />
          </Link>
        }
      />
    </main>
  )
}
