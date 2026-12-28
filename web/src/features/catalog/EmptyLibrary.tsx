import { BookOpen, Upload } from 'lucide-react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { useCurrentUser } from '@/features/auth/current-user'
import { canUpload } from '@/features/auth/roles'
import { Notice } from './Notice'

export function EmptyLibrary() {
  const mayUpload = canUpload(useCurrentUser().data)
  return (
    <Notice
      icon={BookOpen}
      title="Perpustakaan masih kosong"
      description={
        mayUpload
          ? 'Unggah PDF pertama, lalu semua pembaca bisa membukanya dari sini.'
          : 'Buku yang sudah diunggah akan muncul di sini.'
      }
    >
      {mayUpload && (
        <Button asChild className="rounded-full">
          <Link to="/admin/upload">
            <Upload aria-hidden />
            Unggah buku
          </Link>
        </Button>
      )}
    </Notice>
  )
}
