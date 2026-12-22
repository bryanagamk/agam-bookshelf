# AB-041 · Spike seleksi teks mobile

**Status:** menunggu uji pemilik di iOS Safari dan Android Chrome sungguhan, lalu keputusan di Gate 1.
Kode prototipe ada di branch lokal `ab-041-spike-code` dan tidak di-merge.

Penanda bukti: **[uji]** diukur di spike ini · **[kutipan]** dari sumber luar · **[dugaan]** belum terbukti.

## Rekomendasi untuk AB-032

1. **Satu model untuk semua cara memilih:** rentang karakter `{page, start, end}` pada teks halaman.
   `quote` dan `rects` diturunkan dari situ.
2. **Seleksi bawaan browser sebagai cara utama**, hasilnya dibulatkan ke kata utuh.
3. **Mode "ketuk kata awal → ketuk kata akhir" sebagai cara kedua di layar sentuh**, ditambah tombol
   geser awal/akhir per kata. Tombol itu berguna di kedua mode dan bisa dipakai dengan keyboard.
4. **Menu warna di bilah bawah**, bukan mengambang di dekat seleksi, supaya tidak berebut tempat dengan
   menu bawaan ponsel.

Yang bisa mengubahnya setelah uji di ponsel (langkah A–F ada di halaman uji):

| Hasil di ponsel | Keputusan |
| :--- | :--- |
| A, B, D, E pas di iOS dan Android | Rekomendasi tetap; mode ketuk boleh ditunda |
| A, B, atau D gagal di salah satu | Mode ketuk menjadi default di platform itu |
| Hanya E gagal | Rekomendasi tetap; halaman putar dicatat sebagai batasan seleksi bawaan, pakai mode ketuk di sana |
| Hanya C gagal | Seleksi bawaan saja; mode ketuk tidak dibuat sebelum penyebabnya jelas |
| C gagal bersama A, B, atau D | Berhenti dan rancang ulang sebelum AB-032 dimulai |
| F gagal (gulir/usap ikut memilih kata) | Mode ketuk perlu tombol masuk/keluar yang jelas |

## Hasil per browser

| Browser | Seleksi bawaan | Ketuk dua kata |
| :--- | :--- | :--- |
| Chromium 159 Linux, emulasi ponsel | Konversi ke rect **lolos**; gerakan jarinya **tidak teruji** | **Lolos** |
| Chromium 159 Linux, mouse | **Lolos** | **Lolos** (klik) |
| Android Chrome sungguhan | Menunggu uji pemilik | Menunggu uji pemilik |
| iOS Safari sungguhan | Menunggu uji pemilik | Menunggu uji pemilik |

**Batas emulasi [uji]:** tekan-lama di Chromium Linux tidak memilih kata, sudah dicoba dengan headless
lama dan baru serta beberapa flag sentuh. Gagang seleksi dan menu Android juga tidak ada. Seleksi
bawaan di emulasi dibuat lewat API `Selection`, jadi yang terbukti adalah perhitungannya, bukan rasanya
di jari.

## Pengukuran [uji]

PDF: `testdata/pdf/text-with-metadata.pdf`, teks 12 pt. Halaman putar dibuat dengan menyisipkan
`/Rotate` ke PDF yang sama, karena testdata tidak punya halaman putar.

**Presisi rect terhadap glyph di canvas** (10 kata, lebar halaman 404 px dan 1224 px).
Semua persentase zoom di laporan ini relatif terhadap pas-lebar di ponsel (404 px = 100%). Di toolbar
pembaca, 816 px (200% di sini) tertulis 100% dan 1224 px (300% di sini) tertulis 150%.


| Kondisi | Hasil |
| :--- | :--- |
| DPR 1 / 2 / 2,625 / 3, font Liberation Sans (kasus terbaik) | tinta terpotong ≤ 0,5 px, ruang kosong berlebih ≤ 2 px |
| Rect ternormalisasi antar zoom dan DPR | selisih ≤ 0,0012 lebar/tinggi halaman |
| Putar 90° / 180° / 270° | selisih ≤ 0,0006 dari halaman tegak; 3 baris → 3 rect |
| Font sans-serif perangkat = Inter | geser ≤ 0,0022 |
| Font sans-serif perangkat = DejaVu Sans (sangat lebar) | geser sampai 0,0042, yaitu 1,68 px pada teks 8 px (108 kata, diukur saat review) |

Angka ≤ 0,5 px berlaku bila font perangkat bermetrik sama dengan font PDF, seperti Liberation Sans untuk
Helvetica. Text layer memakai font perangkat, bukan font PDF. Lebar baris disamakan oleh pdf.js, tetapi posisi kata
di tengah baris bisa bergeser sedikit. Font bawaan Android dan iOS berbeda dari yang diuji di sini.

**Ketepatan ketukan**, dengan galat jari acak (simpangan baku per sumbu, 20 ketukan per sel):

| Tinggi teks di layar | galat 3 px | galat 6 px |
| :--- | :--- | :--- |
| 7,9 px (halaman Letter pas-lebar di ponsel) | 20/20 | **12/20** |
| 16 px (200%) | 20/20 | 20/20 |
| 24 px (300%) | 20/20 | 20/20 |

Pada ukuran pas-lebar, baris terlalu rapat untuk ujung jari. Karena itu tombol geser per kata diperlukan.

**Perilaku:**

| Skenario | Hasil |
| :--- | :--- |
| Seret mouse dari tengah "garden" ke tengah "index" di baris berikutnya | per kata: utuh; tanpa pembulatan: "den window … ind" |
| Seret mouse mulai dari margin kosong | tidak memilih apa pun; pembulatan kata tidak menolong |
| Ketuk 15 px di luar baris | kata terdekat terpilih (jangkauan 24 px) |
| Usap samping / gulir dalam mode ketuk | halaman bergerak, tidak ada kata terpilih |
| Usap samping saat ada seleksi | halaman tidak berpindah, seleksi bertahan |
| Zoom saat ada seleksi | seleksi bertahan, highlight meleset ≤ 1,1 px dari seleksi |
| Seleksi melintasi dua halaman | satu hasil per halaman |
| PDF hasil pindai | dikenali lewat `textLayerStatus = 'empty'` |
| Tombol geser per kata dengan keyboard | berfungsi |

Belum diuji: pembaca layar, menu bawaan, dokumen multi-kolom, teks miring selain kelipatan 90°, teks
kanan-ke-kiri, dan CJK.

![Mode ketuk dua kata, emulasi ponsel](ab-041-ketuk-dua-kata.png)
![Seleksi tiga baris pada halaman putar 90°](ab-041-halaman-putar-90.png)

## Yang diketahui dari sumber luar [kutipan]

- Menggeser gagang seleksi hanya memicu `selectionchange`, tanpa event sentuh, di iOS Safari 9.3 dan
  Android Chrome. Catatan April 2016, jadi perlu dipastikan lagi:
  [robertknight](https://gist.github.com/robertknight/ad9f1bca8280b3fa325817aa3ed9935c).
- Penulis perbaikan seleksi mobile pdf.js (April 2024) menulis bahwa di Safari mobile seleksi "still broken
  in random and fun ways" dan perbaikannya di luar cakupan PR itu; Chrome memicu pointer event secara tidak
  konsisten: [pdf.js #17923](https://github.com/mozilla/pdf.js/pull/17923).
- Seleksi yang meloncat saat jari melewati area kosong dilaporkan di Firefox Android, dan pelapor menyebut
  Chrome Android serta Safari iOS juga: [pdf.js #17912](https://github.com/mozilla/pdf.js/issues/17912).
  Laporan itu ditutup oleh #17923 (Mei 2024), yang tidak memperbaiki Safari mobile.

**[dugaan]** Risiko terbesar adalah langkah B di iOS Safari. Pembaca kita memakai teknik yang sama dengan
pdf.js, dan sumber di atas menyebut teknik itu tidak memperbaiki Safari mobile.

## Dampak pada API overlay

`renderPageOverlay` cukup dan tidak perlu diubah. Untuk AB-032:

- Baca seleksi dari `selectionchange` dengan jeda (200 ms di prototipe); jangan menunggu `pointerup`.
- Simpan hasil terakhir saat seleksi hilang, karena mengetuk tombol dapat menghapus seleksi.
- Mode ketuk memakai `click` di pembungkus `PdfReader` dan mematikan `user-select` pada text layer. Klik
  pada highlight harus diuji lewat koordinat di handler yang sama.
- Seleksi panjang hanya mempertahankan halaman kedua ujungnya; halaman di tengah bisa hilang dari hasil.
  Batasi seleksi ke satu halaman, atau minta pembaca mempertahankan seluruh rentang.
- Gabungkan rect per baris menurut arah teks; pada halaman putar 90°/270° baris berjalan vertikal.
- Batas kontrak (200 rect, quote 10.000 karakter) belum diperiksa di prototipe.
- Prototipe menyambung baris dalam `quote` dengan spasi. Kontrak hanya menyebut "plain text", jadi aturan ini
  perlu ditetapkan di AB-032.
