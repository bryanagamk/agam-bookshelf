# `web/`: SPA Agam Bookshelf

Vite + React + TypeScript + Tailwind, React Router, TanStack Query.

| Perintah (dari root repo) | Fungsi |
| :--- | :--- |
| `pnpm --dir web dev:mock` | Dev server tanpa backend; `/api` dijawab MSW (`VITE_USE_MOCK=1`) |
| `make dev` | Dev server + server Go |
| `pnpm --dir web check:bundle` | Build produksi + rincian ukuran bundle per halaman |

## Mock

User bawaan adalah Budi (reader). `/?mock_user=admin`, `siti` (kata sandinya masih buatan admin),
`budi`, atau `keluar` menggantinya di tab itu. Di halaman login, email contoh (mis.
`admin@example.com`) memilih usernya; kata sandi `salah` selalu ditolak, dan setelah lima kali login
terkunci sampai halaman dimuat ulang. Skenario lain (error, contoh bernama) dipilih per request dengan
header `x-mock-status` / `x-mock-example`, lihat [`api/README.md`](../api/README.md).
Contoh semua komponen dasar ada di `/_komponen` (hanya dev).

Isi perpustakaan dipilih dengan `/?mock_books=`: `biasa` (60 buku, sengaja tidak rapi), `kosong`, `satu`,
`banyak` (600), atau `gagal` (halaman kedua gagal sampai "Coba lagi" ditekan).

## Menambah halaman

Setiap fitur mengekspor route dari `src/features/<fitur>/routes.tsx`; `src/app/routes.tsx` hanya
merangkainya. Halaman di-lazy-load dan mengekspor `Component`:

```tsx
export const shelvesRoutes: RouteObject[] = [
  { path: 'shelves', lazy: () => import('./ShelvesPage') },
]
```

Reader adalah route layar penuh di luar `AppShell`; lihat [Reader](#reader).

## Memanggil API

```ts
useQuery({
  queryKey: ['books', id],
  queryFn: ({ signal }) =>
    unwrap(api.GET('/api/books/{bookId}', { params: { path: { bookId: id } }, signal })),
})
```

`unwrap` melempar `ApiError`; bercabanglah pada `error.code` dan tampilkan `errorMessage(error)`.
401 dengan `code: unauthorized` otomatis mengarah ke `/login?next=…`. 401 lain (mis.
`invalid_credentials`) tidak, begitu juga 401 dari request yang dimulai sebelum login terakhir.

Cookie sesi dipakai bersama semua tab, jadi `connectSession` menjaga satu user per tab tanpa kode
tambahan di halaman: bila akun berganti di tab lain, cache dibuang dan halaman dipasang ulang untuk
user yang baru; request yang mengubah data dari tab usang dan respons milik sesi sebelumnya ditolak
dengan `code: session_changed`. Ini hanya berlaku untuk panggilan lewat `api`; `sendBeacon` atau
`fetch` langsung harus memanggil `confirmSession` sendiri.

Semua route di dalam `RequireUser` (lihat `src/app/routes.tsx`) baru tampil setelah user diketahui,
jadi `useCurrentUser().data` sudah terisi di sana. Halaman admin dibungkus `RequireAdmin`; keduanya
ada di `src/features/auth/guards.tsx`.

## Komponen dan tema

Komponen dasar berasal dari **shadcn/ui** (gaya `new-york-v4`, Radix) di `src/components/ui`.
Pakai yang ada; jangan membuat tombol, input, atau dialog sendiri di halaman fitur.

```tsx
import { Button } from '@/components/ui/button'

<Button loading={mutation.isPending}>Simpan</Button>
<Button asChild variant="secondary"><Link to="/shelves">Buka rak</Link></Button>
```

Tombol aksi di halaman (Masuk, Simpan, Lanjutkan, Kembali ke katalog) memakai `rounded-full`; tombol di
dalam dialog, menu, dan toolbar memakai bentuk bawaannya.

Di atasnya ada pembungkus untuk pola yang berulang, di `src/components`: `TextField` (label,
petunjuk, error, dan atribut aria), `PasswordField`, `ConfirmDialog`, `BottomSheet` (sheet ponsel yang bisa ditarik),
`SkeletonGroup`, `StatusMessage`, `PageHeader`, dan `toast`. Contohnya ada di `/_komponen`.

**Menu.** Kode menu tidak ikut bundle awal. Taruh isinya di file sendiri dan muat lewat
`deferMenu(…)` (`src/components/deferred.tsx`, contoh: `StatusMenu`); tombolnya tetap
langsung tampil, dan tekanan sebelum menunya siap tidak hilang. Jangan mengimpor `ui/dropdown-menu`
atau `ui/tooltip` langsung dari halaman atau `AppShell`.

**Dialog.** Dialog, sheet, atau panel yang dimuat belakangan memakai `deferDialog(…)`
(`src/components/deferred-dialog.tsx`, contoh: `GoalDialog`), bukan `React.lazy`: berkas yang gagal
diunduh pada `lazy` mengganti seluruh halaman. Pasang sejak awal dengan `open={false}`.

**Mencoba lagi.** Chromium mengingat modul yang gagal diunduh sampai halamannya dimuat ulang. Karena
itu yang bisa dicoba lagi di tempat diunduh dulu dengan `fetch`: `deferDialog` dan `deferMenu`
melakukannya sendiri, yang lain lewat `careful(() => import(…))` (`src/lib/preload.ts`, dipasang oleh
`scripts/retry-imports.ts`). Di dev server tidak, jadi menguji kegagalan butuh hasil build
(`e2e/tests/late-dialogs.spec.ts`).

**Menambah komponen.** `npx shadcn add <nama>` bekerja bila `ui.shadcn.com` bisa diakses. Bila
diblokir, salin sumbernya dari GitHub:
`https://raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/registry/new-york-v4/ui/<nama>.tsx`.
Lalu sesuaikan:

1. Impor `cn` dari `@/lib/utils`; hapus `"use client"`.
2. Hapus semua kelas `dark:`. Token sudah berganti sendiri, dan reader punya tema terpisah.
3. Target sentuh minimal 44px. Ukuran lebih kecil hanya lewat varian `dense:` (layar lebar + mouse).
4. Yang memakai `Portal`: beri `container={usePortalContainer()}` supaya ikut tema reader.
5. Terjemahkan teks bawaan seperti "Close", dan pasang hanya bila ada halaman yang memakainya.

**Token** ada di `src/index.css`:

| Token | Untuk |
| :--- | :--- |
| `background`, `card`, `popover`, `muted`, `secondary` | Permukaan, dari halaman sampai lapisan mengambang |
| `foreground`, `muted-foreground` | Teks utama dan sekunder |
| `primary`, `primary-soft` | Satu-satunya warna aksen: aksi utama, pilihan aktif, progres |
| `destructive` | Hapus dan error |
| `border`, `input`, `ring`, `track`, `segment` | Garis, batas isian, fokus, rel progres, pilihan aktif bersegmen |
| `highlight-{yellow,green,blue,red}` | Warna highlight |
| `sidebar-*` | Sidebar desktop |

Preferensi tersimpan di `localStorage['agam.theme']`; `public/theme-init.js` memasangnya sebelum
render pertama. Tema reader terpisah (Otomatis/Terang/Sepia/Gelap): jangan memakai key itu atau
mengubah `data-theme` di `<html>`. Huruf Plus Jakarta Sans disajikan sendiri, subset Latin (27 KB).

Layar pembuka (lambang, bilah kemajuan, "Muat ulang") ada di `index.html` sendiri, jadi tampil sebelum
CSS dan JavaScript aplikasi. Bilahnya maju per langkah yang selesai: HTML, CSS (`public/boot.js`),
JavaScript, kode halaman, akun (`src/app/boot.ts`). Tampilan yang hanya menunggu sebelum halaman pertama
punya isi memasang `BootHold`. Warna atau lambang berubah: ubah juga di `index.html`, lalu buat ulang
gambar layar awal iPhone dan iPad dengan `node scripts/startup-images.ts`. iPhone berlayar baru: tambahkan
ukurannya di skrip itu; tanpa gambar yang pas, layar awalnya kosong.

`/THIRD_PARTY_NOTICES.txt` dibuat saat build dari paket yang benar-benar masuk ke bundle, beserta teks
lisensinya (`scripts/third-party-notices.ts`). Build gagal bila sebuah paket tidak membawa lisensi,
atau bila pdf.js memuat pustaka baru. Bila menyalin kode atau huruf dari luar npm, taruh lisensinya di
`scripts/notices/` dan daftarkan di `COPIED`.

## Reader

`PdfReader` mengurus kontrolnya sendiri: mengambang dan bisa disembunyikan di ponsel, satu bilah
tipis di layar lebar. Halaman menambah kontrol lewat `toolbarStart`, `toolbarEnd`, `actions`,
`menuItems`, dan `children`. Pakai `ReaderAction` untuk tombol (bentuknya mengikuti tempatnya) dan
`ReaderPanel` untuk panel (samping di desktop, sheet di ponsel). Contoh lengkap dengan bookmark dan
highlight: `src/app/dev/desain/ReaderPreview.tsx`.

## Progres baca

`ReaderPage` memuat progres sebelum membuka buku; `useProgressSync` menyimpannya.

- Paling banyak satu `PUT` per 5 detik. Saat tab disembunyikan atau ditutup, posisi terakhir dikirim
  dengan `sendBeacon`; saat keluar dari reader, langsung dengan `PUT`. Dua itu tidak menunggu 5 detik.
- Posisi yang belum dikonfirmasi server ada di `localStorage` per user (`agam.reader.progress.<id>`),
  satu per buku. Dikirim lagi saat online, tiap 30 detik, dan saat user itu membuka buku lagi.
- Tab yang terlihat lagi mengikuti perangkat lain bila perangkat itu membaca lebih akhir.
- Bila progres gagal dimuat, buku tidak dibuka: mulai dari halaman 1 akan menimpa posisi aslinya.
- Semua permintaan yang mengubah data, termasuk login dan `sendBeacon`, ditolak (403) bila alamat
  aplikasi berbeda dari `APP_BASE_URL`. Di dev: buka alamat yang sama persis dengan `APP_BASE_URL`.

## Halaman yang dibaca

Untuk pencapaian; aturannya di `docs/rancangan-pencapaian.md` §5. Kodenya di `src/features/reader/reading`.

- Reader memberi tahu halaman mana yang tampil (`onPagesShown`) dan kapan pengguna menggulir (`onUserScroll`).
  `PageTimer` menjumlahkan waktunya. Ia hanya berdetak selama ada halaman yang ditunggu, jadi hampir selalu diam.
- Yang sudah dihitung langsung masuk antrean `agam.reader.read.<id>` di `localStorage` (`src/lib/read-pages.ts` dan
  `read-queue.ts`), sebelum dikirim. Tanpa penyimpanan, antreannya bertahan selama tab terbuka.
- `sendReads` mengirimnya: tiap menit selama aplikasi tampil (`features/offline/sync.ts`), saat reader ditutup, saat tab
  disembunyikan, saat tersambung lagi, sebelum pencapaian dimuat, dan sebelum keluar akun. Selalu sebelum posisi baca di
  antrean, dan tanpa menanyakan bukunya. Mengirim dua kali tidak mengubah apa pun di server.
- `useAchievements` menambahkan yang belum terkirim, dan yang baru terkirim selama jawaban barunya belum datang.
- Tanggalnya dari `localDay()`. Selisih jam perangkat dengan server disimpan di `agam.clock`.

## Highlight

Mesinnya di `src/features/annotations/engine`; coba di `/dev/highlight` (hanya dev, tanpa API).

- `useTextSelection(root)` mengikuti seleksi bawaan browser dan membulatkannya ke kata. `take()`
  memberi satu `{ page, quote, rects }` **per halaman**, siap untuk `createHighlight`.
- Hasilnya semua atau tidak sama sekali: `status` selain `ready` berarti lebih dari 5 halaman,
  melewati batas kontrak (10.000 karakter, 200 kotak), atau halaman di tengah belum dimuat.
- `HighlightLayer` menggambar lewat `renderPageOverlay`. Ia tidak menangkap pointer, supaya teks di
  bawahnya tetap bisa diseleksi. Ketukan dicari dengan `onPageTap` + `highlightAt`.
- Baris dalam `quote` disambung dengan spasi. Kata yang terpenggal di ujung baris tidak disatukan.
- Judul dengan jarak antarhuruf yang lebar bisa menghasilkan `quote` seperti "h u r u f": pdf.js
  membaca jarak itu sebagai spasi, jadi setiap huruf juga dihitung sebagai satu kata.

## Offline (PWA)

- `src/pwa/sw.js` adalah service worker, ditulis sendiri karena tugasnya hanya dua: halaman dan berkas aplikasi dari
  perangkat. Server diperiksa sesudah halamannya dijawab (D59), kecuali saat memuat ulang atau bila salinannya tidak lengkap. `scripts/service-worker.ts` menambahkan versi dan daftar berkas saat build,
  dan memberi `index.html` versi yang sama (`<meta name="agam-build">`). Di dev server tidak ada service worker.
- Semua potongan ikut disimpan, jadi halaman baru tidak perlu didaftarkan. `/api` dan URL bertanda tangan jangan pernah
  masuk cache ini.
- `src/pwa/updates.ts` memindahkan halaman ke versi baru: yang belum disentuh begitu versi itu lengkap di perangkat, yang
  lain saat pengguna berpindah halaman. Memuat ulang selalu dengan `reloadPage()` (`src/lib/reload.ts`), bukan
  `location.reload()`, yang bisa mendapat salinan lama lagi. Kode yang memuat ulang tanpa diminta wajib bertanya ke `mayReload` (`src/lib/unsaved-work.ts`). Pekerjaan di memori yang bertahan saat pindah halaman
  harus didaftarkan dengan `setUnsavedWork`; `guardLogout` bila keluar akun juga harus bertanya.
- Batas waktu untuk halaman di `sw.js` jangan dihapus, juga untuk membaca buku offline (AB-051): service worker yang
  tidak pernah menjawab navigasi tidak bisa dipulihkan dari server.
- `src/lib/connection.ts` mencocokkan status offline bila browser melewatkan event `online`.
- Tanpa server, aplikasi dibuka dengan akun terakhir dari `localStorage` (`agam.account`: id, nama, peran); user itu
  bertanda `unverified` dan tanpa email. 401 menghapusnya.
- Isi yang gagal dimuat memakai `components/LoadFailed`: saat offline ia mengatakan "Butuh internet", dan query-nya dimuat
  ulang sendiri saat online.
- Mematikannya dari server: `docs/runbook.md` §9.

### Buku offline

Kodenya di `src/features/offline`. Buku disimpan hanya bila diminta, untuk semua peran, di IndexedDB `agam-offline`
per akun: potongan 1 MB, sampul, detail, dan anotasi terakhir dari server.

- Tiap potongan ditulis dalam satu transaksi dengan catatan kemajuannya, jadi yang terputus selalu bisa dilanjutkan.
  Jangan pernah memegang seluruh berkas di memori; `openFile` memberi reader satu potongan setiap kali.
- IndexedDB, bukan OPFS: menulis OPFS dari halaman baru ada di Safari 26, dan OPFS tidak punya transaksi. Isinya
  `ArrayBuffer`, bukan `Blob`.
- Yang diperiksa saat menyimpan: ukuran total dari `Content-Range`, panjang tiap potongan, dan `file_sha256` di detail
  buku sebagai nomor versi berkasnya. Isinya sendiri **tidak** dicocokkan dengan sidik itu: `crypto.subtle.digest`
  hanya menerima berkas utuh di memori.
- Perubahan yang belum terkirim **tidak** di sana, tetapi di `localStorage` per akun (`src/lib/pending.ts` menghitungnya).
  Hanya konfirmasi server, atau pengguna sendiri, yang boleh menghapusnya. Sesi habis tidak menghapus apa pun,
  kecuali pengguna sudah meminta keluar dan jawabannya hilang (`agam.leaving`, `features/auth/leaving.ts`); yang ia
  tulis sesudah itu tetap ada.
- Posisi baca: aturannya di `features/reader/progress/deliver.ts`, dan `positions.test.ts` memeriksanya dalam urutan
  acak. Posisi perangkat lain yang belum pernah ditampilkan di sini tidak pernah ditimpa, juga bila yang di sini lebih
  baru: reader pindah ke sana dan menawarkan "Kembali ke hlm. N". Yang ditulis perangkat ini sendiri tidak
  memindahkan reader. Karena itu server ditanya sebelum mengirim, kecuali ia baru saja menjawab.
- Yang dihapus dikirim sebelum yang baru: highlight atau catatan yang dibuat ulang tampak sama dengan yang dihapus.
- `sync.ts` mengirimnya saat online, satu tab setiap kali. Buku yang sedang dibuka dikirim oleh reader-nya sendiri.
- Buku yang sudah dihapus di server: salinannya dibuang, tulisan yang belum terkirim tetap bisa disalin di Profil.
- Keluar akun lewat `useLogout`: mengirim dulu, bertanya bila ada yang akan hilang, lalu menghapus semuanya dari perangkat.

## Pratinjau desain

Hanya ada di dev server, dengan data contoh dan tanpa API: `/_desain/katalog` (juga
`?keadaan=kosong` dan `?keadaan=memuat`), `/_desain/buku/muson`, `/_desain/reader`.

## Batas bundle

`vite build` **gagal** bila kerangka + salah satu halaman (selain reader) mencapai 200 KB gzip, atau
bila MSW, data mock, atau `src/app/dev` ikut ter-bundle (`scripts/bundle-budget.ts`). File huruf
tidak termasuk hitungan itu.

### Beranda

- `features/home`: halaman pertama. Setiap bagian punya query dan "Coba lagi" sendiri, dan tidak ditampilkan bila kosong.
  Bagian tampil berurutan dari atas, supaya yang sudah tampil tidak bergeser.
- Query yang harus segar setelah membaca memakai key berawalan `['books', 'continue']`.
- Tautan ke halaman buku dan reader memakai `state={fromHome}`, supaya "kembali" menuju ke sini lagi.
- Menu bawah ponsel (`bottomNav` di `app/nav.ts`) paling banyak 5. Selebihnya masuk ke menu akun (`UserMenu`).

### Katalog

- `/catalog?q=&language=&tag=&author=&publisher=&series=&sort=` bisa ditautkan dari halaman lain
  (`features/catalog/catalog-params.ts`); buat tautannya dengan `catalogWith`. Tautan lama `/?q=…` dipindahkan ke
  sana (`movedToCatalog`), jadi jangan memakai nama parameter itu di Beranda. Selain `series`, filternya boleh berulang (`?tag=a&tag=b`, paling
  banyak 20): dalam satu filter berarti ATAU, antarfilter DAN.
- Mulai 1280px katalog menampilkan `FilterPanel` di kanan; tombol "Tampilan dan filter" lalu hanya berisi
  tampilan, urutan, dan seri. Di layar lebih sempit, dan di halaman rak, semua filter ada di tombol itu.
- Query buku memakai key berawalan `['books']`; invalidate itu setelah buku atau progres berubah.
- Tautan ke halaman yang punya `BackLink` memakai `state={fromApp}`, supaya "kembali" mempertahankan
  filter dan posisi gulir.
- Sampul selalu lewat `BookCover`: ia menangani buku tanpa sampul, sampul rusak, dan sampul mendatar.
