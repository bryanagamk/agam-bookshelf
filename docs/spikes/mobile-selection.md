# AB-041 · Spike seleksi teks mobile

**Status:** pendekatan **menunggu Gate 1**. Seleksi bawaan sudah dicoba di iPhone asli dengan bukti terbatas.
Uji wajib untuk AB-032 di Android dan iPhone asli dinyatakan OK oleh pemilik pada 2026-12-23.
Kode prototipe ada di branch lokal `ab-041-spike-code` dan tidak di-merge.

Penanda bukti: **[uji]** diukur di spike ini · **[pemilik]** dicoba pemilik di perangkatnya ·
**[kutipan]** dari sumber luar · **[dugaan]** belum terbukti.

## Rekomendasi untuk AB-032

1. **Seleksi bawaan browser adalah cara utama** di semua perangkat, dibulatkan ke kata utuh.
2. **Menu warna ada di bawah layar**, tidak mengambang di dekat seleksi. Di iPhone, menu Copy/Look Up/Translate
   muncul di atas seleksi dan menutupi baris di atasnya.
3. **Mode "ketuk kata awal → ketuk kata akhir" adalah cadangan, bukan syarat AB-032.** Bangun hanya bila
   uji di Android atau iPhone gagal, menurut tabel di bawah. Alasannya: seleksi bawaan berfungsi di iPhone,
   sedangkan mode ketuk belum pernah dicoba di ponsel. Dalam simulasi galat acak 6 px, ketukannya hanya tepat
   12 dari 20 pada teks pas-lebar, dan 20 dari 20 mulai zoom 200%.
4. **Simpan seleksi sebagai rentang karakter** `{page, start, end}`, lalu turunkan `quote` dan `rects` dari situ.
   Dengan begitu mode ketuk bisa ditambah tanpa mengubah engine. Tombol geser awal/akhir per kata juga bisa
   memakai model ini; disarankan untuk pengguna keyboard, tetapi bukan syarat.

### Uji wajib sebelum AB-032 dinyatakan selesai

Jalankan di **Android Chrome** dan di **iPhone**, pada perangkat asli dengan reader sungguhan. Catat versi OS dan
browser. Satu kode dianggap gagal bila salah satu syaratnya tidak terpenuhi.

| Kode | Langkah | Lolos bila | Android | iPhone |
| :--- | :--- | :--- | :---: | :---: |
| A | Tahan satu kata, lalu pilih warna | hanya kata itu yang terpilih; highlight menutupinya; `quote` sama | [ ] | [ ] |
| B | Geser gagang ke baris berikutnya melewati ruang kosong di ujung baris, lalu pilih warna; tiga kali berturut-turut tanpa memuat ulang | seleksi tidak meloncat; highlight dan `quote` sama dengan teks yang dipilih, ketiganya | [ ] | [ ] |
| D | B setelah zoom diperbesar | sama dengan B | [ ] | [ ] |
| E | B di halaman putar 90° | sama dengan B | [ ] | [ ] |
| G | Lihat menu bawaan saat teks terpilih | menu tidak menutupi pilihan warna | [ ] | [ ] |
| H | Batalkan seleksi, lalu gulir dan usap ganti halaman | keduanya tetap berfungsi | [ ] | [ ] |

Dua kode berikut menguji mode ketuk dan **hanya dijalankan bila A, B, D, atau E gagal** di platform itu:

| Kode | Langkah | Lolos bila |
| :--- | :--- | :--- |
| C | Ketuk kata awal, lalu ketuk kata akhir di baris berikutnya. Bila hanya E yang gagal, lakukan di halaman putar | teks di antaranya terpilih tepat, boleh dengan bantuan tombol geser per kata |
| F | Gulir dan usap ganti halaman dalam mode ketuk | halaman bergerak dan tidak ada kata terpilih |

**Hasil [pemilik], 2026-12-23:** halaman uji AB-032 (`1a31001`) dinyatakan OK di Android dan iPhone asli.
Pemilik menyampaikannya sebagai satu hasil; hasil per langkah, versi OS, dan versi browser tidak dicatat.
Karena itu kotak di tabel dibiarkan kosong.

C dan F diuji dengan implementasi awal mode ketuk di branch AB-032. Prototipe spike hanya ada di branch lokal
`ab-041-spike-code`; ia boleh menjadi contoh, tetapi tidak bisa diandalkan tersedia. Kode A–F sama dengan
langkah di halaman uji spike; G dan H ditambahkan di sini.

### Keputusan menurut hasil uji

Berlaku per platform. Setiap hasil A, B, D, E, dan C jatuh ke tepat satu baris.

| A, B, dan D | E | C | Keputusan |
| :--- | :--- | :--- | :--- |
| semua lolos | lolos | tidak diuji | Seleksi bawaan saja; mode ketuk tidak dibuat |
| semua lolos | gagal | lolos | Seleksi bawaan tetap; mode ketuk dibuat untuk halaman putar |
| semua lolos | gagal | gagal | Seleksi bawaan tetap; highlight di halaman putar tidak didukung di platform itu dan pengguna diberi tahu |
| ada yang gagal | apa pun | lolos | Mode ketuk dibuat dan menjadi default di platform itu |
| ada yang gagal | apa pun | gagal | Berhenti dan rancang ulang sebelum AB-032 dilanjutkan |

F, G, dan H tidak mengubah pilihan di atas, tetapi harus diperbaiki sebelum AB-032 selesai:

- F gagal: mode ketuk perlu tombol masuk/keluar yang jelas.
- G gagal: pindahkan pilihan warna.
- H gagal: perbaiki gestur reader.

## Hasil per browser

| Browser | Seleksi bawaan | Ketuk dua kata |
| :--- | :--- | :--- |
| Chromium 159 Linux, emulasi ponsel | Konversi ke rect **lolos**; gerakan jarinya **tidak teruji** | **Lolos** |
| Chromium 159 Linux, mouse | **Lolos** pada skenario di bawah; kadang kosong pada sebagian baris (lihat "Masalah terbuka") | **Lolos** (klik) |
| iPhone asli | **Berfungsi**, bukti terbatas (lihat di bawah) | Belum diuji |
| Android Chrome, perangkat asli | **Belum diuji** | Belum diuji |

### Bukti iPhone [pemilik]

1. **Halaman uji v2, satu screenshot.** iPhone asli, WebKit di dalam viewer aplikasi; ini bukan Safari yang
   terverifikasi. Seleksi bawaan dengan "per kata" memilih "bookmark quiet index." di halaman 2. Gagang iOS
   terlihat, hasilnya 1 kotak, dan kotak itu menutupi teksnya. Menu iOS muncul di atas seleksi. Halaman uji
   menandai "belum sesuai" hanya karena teks itu bukan target langkah A.
2. **Pratinjau AB-042**, yaitu reader baru dengan pilihan warna di bawah layar. Pemilik diminta menahan kata,
   menggeser gagang ke baris berikutnya, memilih warna, lalu mengulang 2–3 kali. Jawabannya: "Highlight sudah
   ok". Browser dan jumlah percobaan tidak disebut.

**Yang tidak diketahui:**

- Langkah A–F di halaman uji tidak diselesaikan, jadi tidak ada hasil salinan, versi iOS, atau user agent.
- Halaman putar, zoom, dan mode ketuk belum diuji di iPhone.
- Pratinjau AB-042 memakai seleksi apa adanya, tanpa pembulatan kata. Jadi bukti pembulatan kata di iPhone hanya
  satu screenshot dari halaman uji.
- Tepi highlight di pratinjau itu dikoreksi dengan mengukur Literata, huruf PDF contohnya yang sudah diketahui
  (`edgeOf()` di kode AB-042). Kerapiannya tidak otomatis berlaku untuk PDF dengan huruf lain.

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

Pada ukuran pas-lebar, baris terlalu rapat untuk ujung jari. Bila mode ketuk dibangun, tombol geser per kata
diperlukan.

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

Belum diuji: pembaca layar, dokumen multi-kolom, teks miring selain kelipatan 90°, teks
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

**[dugaan]** Risiko terbesar sekarang adalah menggeser gagang melewati ruang kosong di Android Chrome. Laporan di
atas menyebut gejala itu di sana, dan kita belum mengujinya.

## Masalah terbuka untuk AB-032

- **Batas highlight di tengah baris bisa meleset beberapa piksel** pada PDF nyata (temuan AB-042), karena text
  layer memakai huruf pengganti. Ini sejalan dengan pengukuran font di atas.
- **Seleksi dengan seret mouse kadang kosong pada sebagian baris:** 6 dari 21 di zoom 100%, juga sebelum AB-042
  (temuan AB-042). Cari sebabnya sebelum membangun engine. Petunjuk dari AB-011: di Chromium, seret pada teks
  kecil berposisi absolut kadang menghasilkan seleksi kosong tergantung posisi sub-piksel, juga tanpa pdf.js.
  Belum dipastikan sebabnya sama.

## Dampak pada API overlay

`renderPageOverlay` cukup dan tidak perlu diubah. Untuk AB-032:

- Baca seleksi dari `selectionchange` dengan jeda (200 ms di prototipe); jangan menunggu `pointerup`.
- Simpan hasil terakhir saat seleksi hilang, karena mengetuk tombol dapat menghapus seleksi.
- Bila mode ketuk dibangun: pakai `click` di pembungkus `PdfReader` dan matikan `user-select` pada text layer.
- Deteksi klik pada highlight lewat koordinat. Highlight berupa tombol menghalangi seleksi teks di bawahnya.
- Seleksi panjang hanya mempertahankan halaman kedua ujungnya; halaman di tengah bisa hilang dari hasil.
  Batasi seleksi ke satu halaman, atau minta pembaca mempertahankan seluruh rentang.
- Gabungkan rect per baris menurut arah teks; pada halaman putar 90°/270° baris berjalan vertikal.
- Batas kontrak (200 rect, quote 10.000 karakter) belum diperiksa di prototipe.
- Prototipe menyambung baris dalam `quote` dengan spasi. Kontrak hanya menyebut "plain text", jadi aturan ini
  perlu ditetapkan di AB-032.
