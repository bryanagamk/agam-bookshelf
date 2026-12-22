import { BookPlus, EllipsisVertical, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Field, FieldLabel } from '@/components/ui/field'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

/** Contoh pemakaian komponen dasar di `/_komponen` (hanya dev). */
export function Component() {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  return (
    <>
      <PageHeader
        title="Komponen"
        description="Komponen dasar untuk halaman aplikasi."
        actions={
          <Button>
            <BookPlus aria-hidden />
            Aksi halaman
          </Button>
        }
      />
      <div className="space-y-10">
        <Section title="Button">
          <Button>Simpan</Button>
          <Button variant="secondary">Sekunder</Button>
          <Button variant="outline">Batal</Button>
          <Button variant="ghost">Lainnya</Button>
          <Button variant="link">Tautan</Button>
          <Button variant="destructive">Hapus</Button>
          <Button loading>Menyimpan</Button>
          <Button disabled>Nonaktif</Button>
        </Section>
        <Section title="Isian">
          <TextField className="max-w-sm" label="Judul" required hint="Maksimal 200 karakter." />
          <TextField
            className="max-w-sm"
            label="Email"
            type="email"
            defaultValue="budi@"
            error="Format email tidak valid."
          />
          <Field className="max-w-sm">
            <FieldLabel htmlFor="galeri-catatan">Catatan</FieldLabel>
            <Textarea id="galeri-catatan" placeholder="Tulis catatan…" />
          </Field>
          <Field className="max-w-sm">
            <FieldLabel htmlFor="galeri-urutan">Urutkan</FieldLabel>
            <Select defaultValue="baru">
              <SelectTrigger id="galeri-urutan" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="baru">Terbaru</SelectItem>
                <SelectItem value="judul">Judul A–Z</SelectItem>
                <SelectItem value="dibaca">Terakhir dibaca</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field orientation="horizontal" className="max-w-sm">
            <Checkbox id="galeri-centang" defaultChecked />
            <FieldLabel htmlFor="galeri-centang">Terapkan judul dari hasil pencarian</FieldLabel>
          </Field>
          <Field orientation="horizontal" className="max-w-sm">
            <FieldLabel htmlFor="galeri-saklar">Rak publik</FieldLabel>
            <Switch id="galeri-saklar" defaultChecked />
          </Field>
        </Section>
        <Section title="Lapisan">
          <Button variant="outline" onClick={() => setDialogOpen(true)}>
            Buka dialog
          </Button>
          <Button variant="outline" onClick={() => setConfirmOpen(true)}>
            Hapus rak…
          </Button>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline">Buka sheet</Button>
            </SheetTrigger>
            <SheetContent side="bottom">
              <SheetHeader>
                <SheetTitle>Filter</SheetTitle>
                <SheetDescription>Panel dari bawah untuk layar kecil.</SheetDescription>
              </SheetHeader>
              <div className="px-5 pb-5">
                <TextField label="Penulis" />
              </div>
            </SheetContent>
          </Sheet>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline">Buka popover</Button>
            </PopoverTrigger>
            <PopoverContent>Isi singkat di dekat pemicunya.</PopoverContent>
          </Popover>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Menu buku">
                <EllipsisVertical aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>
                <Pencil aria-hidden /> Edit buku
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmOpen(true)}>
                <Trash2 aria-hidden /> Hapus
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </Section>
        <Section title="Notifikasi">
          <Button variant="outline" onClick={() => toast.success('Perubahan tersimpan.')}>
            Toast sukses
          </Button>
          <Button variant="outline" onClick={() => toast.error('Buku gagal diunggah.')}>
            Toast error
          </Button>
        </Section>
        <Section title="Pilihan dan status">
          <ToggleGroup type="single" variant="outline" defaultValue="grid" aria-label="Tampilan">
            <ToggleGroupItem value="grid">Grid</ToggleGroupItem>
            <ToggleGroupItem value="list">Daftar</ToggleGroupItem>
          </ToggleGroup>
          <Badge>Baru</Badge>
          <Badge variant="secondary">Sejarah</Badge>
          <Badge variant="outline">Selesai</Badge>
          <Progress value={42} aria-label="Progres baca" className="mt-4 max-w-48" />
        </Section>
        <Section title="Tabs">
          <Tabs defaultValue="bookmark" className="w-full max-w-md">
            <TabsList className="w-full">
              <TabsTrigger value="bookmark">Bookmark</TabsTrigger>
              <TabsTrigger value="catatan">Highlight &amp; catatan</TabsTrigger>
            </TabsList>
            <TabsContent value="bookmark" className="py-3">
              Belum ada bookmark.
            </TabsContent>
            <TabsContent value="catatan" className="py-3">
              Belum ada catatan.
            </TabsContent>
          </Tabs>
        </Section>
        <Section title="Card dan tabel">
          <Card className="w-full max-w-sm">
            <CardHeader>
              <CardTitle>Rak Favorit</CardTitle>
              <CardDescription>12 buku</CardDescription>
            </CardHeader>
            <CardContent>Isi kartu.</CardContent>
          </Card>
          <div className="w-full">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nama</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Peran</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>Budi</TableCell>
                  <TableCell>budi@example.com</TableCell>
                  <TableCell>Pembaca</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </Section>
        <Section title="Skeleton">
          <SkeletonGroup className="w-full max-w-sm space-y-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-4 w-full" />
          </SkeletonGroup>
        </Section>
      </div>
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ubah nama rak</DialogTitle>
            <DialogDescription>Nama rak harus unik.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <TextField label="Nama rak" defaultValue="Favorit" />
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Batal
            </Button>
            <Button variant="destructive" onClick={() => setConfirmOpen(true)}>
              Hapus rak…
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      <div className="flex flex-wrap items-start gap-3">{children}</div>
    </section>
  )
}
