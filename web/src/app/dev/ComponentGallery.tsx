import { useState } from 'react'
import { Button } from '@/components/Button'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Input } from '@/components/Input'
import { Modal } from '@/components/Modal'
import { PageHeader } from '@/components/PageHeader'
import { Skeleton, SkeletonGroup } from '@/components/Skeleton'
import { toast } from '@/components/toast'

/** Contoh pemakaian komponen dasar di `/_komponen` (hanya dev). */
export function Component() {
  const [modalOpen, setModalOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  return (
    <>
      <PageHeader
        title="Komponen"
        description="Komponen dasar untuk halaman aplikasi."
        actions={<Button size="sm">Aksi halaman</Button>}
      />
      <div className="space-y-8">
        <Section title="Button">
          <Button>Simpan</Button>
          <Button variant="secondary">Batal</Button>
          <Button variant="ghost">Lainnya</Button>
          <Button variant="danger">Hapus</Button>
          <Button loading>Menyimpan</Button>
          <Button disabled>Nonaktif</Button>
        </Section>
        <Section title="Input">
          <Input className="w-full max-w-sm" label="Judul" required hint="Maksimal 200 karakter." />
          <Input
            className="w-full max-w-sm"
            label="Email"
            type="email"
            defaultValue="budi@"
            error="Format email tidak valid."
          />
        </Section>
        <Section title="Dialog">
          <Button onClick={() => setModalOpen(true)}>Buka modal</Button>
          <Button variant="danger" onClick={() => setConfirmOpen(true)}>
            Hapus rak…
          </Button>
        </Section>
        <Section title="Toast">
          <Button variant="secondary" onClick={() => toast.success('Perubahan tersimpan.')}>
            Toast sukses
          </Button>
          <Button variant="secondary" onClick={() => toast.error('Buku gagal diunggah.')}>
            Toast error
          </Button>
        </Section>
        <Section title="Skeleton">
          <SkeletonGroup className="w-full max-w-sm space-y-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-4 w-full" />
          </SkeletonGroup>
        </Section>
      </div>
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Ubah nama rak"
        description="Nama rak harus unik."
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Batal
            </Button>
            <Button variant="danger" onClick={() => setConfirmOpen(true)}>
              Hapus rak…
            </Button>
          </>
        }
      >
        <Input label="Nama rak" defaultValue="Favorit" />
      </Modal>
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={async () => {
          await new Promise((resolve) => setTimeout(resolve, 400))
          toast.success('Rak dihapus.')
        }}
        title="Hapus rak Favorit?"
        description="Buku di dalamnya tidak ikut terhapus."
        confirmLabel="Hapus"
        destructive
      />
    </>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      <div className="flex flex-wrap items-start gap-3">{children}</div>
    </section>
  )
}
