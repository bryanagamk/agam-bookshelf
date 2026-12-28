# AB-060 Pencapaian membaca: rancangan kontrak API dan penyimpanan

Status: disetujui pemilik 2026-12-27 (D55): aturan hitung, API, dan database; K1 "ya", K2 "tidak". Tampilan mengikuti gambar 01, 02,
08–16, dan 22 di `origin/ab-059-home-design` tanpa perubahan.

## 1. Ringkasan untuk pemilik

1. Aplikasi mencatat halaman yang benar-benar dibaca setiap hari, juga saat offline. Catatan offline dikirim begitu tersambung.
2. Halaman dihitung setelah tampil 10 detik. Halaman pertama setelah membuka buku atau melompat perlu 20 detik.
3. Halaman yang dilewati saat melompat tidak dihitung. Halaman yang sama dihitung sekali sehari, dari perangkat mana pun.
4. Membaca ulang di hari lain dihitung lagi.
5. Hari mengikuti jam di tempat Anda membaca. Hari yang sudah lewat tidak berubah bila Anda pindah zona waktu.
6. Runtutan menghitung hari membaca saja; hari libur tidak menambah. Tiap minggu, Senin sampai Minggu, boleh libur satu hari.
7. Akibatnya, libur hari Minggu lalu Senin masih aman, karena keduanya di minggu yang berbeda.
8. Target harian bisa diubah kapan saja, dan tidak mengubah runtutan, lencana, atau hari yang lampau.
9. Enam lencana seperti di gambar. Lencana yang sudah didapat tidak pernah hilang.
10. Buku dianggap selesai dibaca bila statusnya selesai dan sedikitnya setengah halamannya benar-benar dibaca.
11. Angka tidak berkurang bila buku dihapus atau menjadi privat. Yang disimpan hanya nomor bukunya, bukan judulnya.
12. Perayaan target muncul sekali sehari dan perayaan buku sekali per buku; perangkat lain tidak mengulangnya.
13. Pengguna lama mulai dari nol untuk halaman, runtutan, dan "1.000 halaman", karena data hariannya tidak pernah ada.
14. Data ini kecil: sekitar 9 MB untuk 50 orang yang membaca setiap hari selama 10 tahun.
15. Yang ditambahkan: tiga endpoint dan tiga tabel. Endpoint yang ada tidak berubah.

## 2. Keputusan yang butuh jawaban pemilik

**K1. Apakah buku yang sudah berstatus selesai sebelum fitur ini ikut dihitung untuk "Buku pertama" dan "Satu seri tamat"?**
Rekomendasi: **ya**. Beranda sudah menampilkan "3 dari 4 buku selesai" dari data yang sama, jadi lencananya cocok dengan itu.
Tanggalnya perkiraan (terakhir kali buku itu dibuka), dan tidak ada perayaan susulan.
Bila tidak: buku itu harus dibaca ulang supaya terhitung.

**K2. Apakah buku yang hanya ditandai selesai, tanpa dibaca di aplikasi, memberi lencana?**
Rekomendasi: **tidak**, supaya lencana tidak bisa didapat dengan satu ketukan. Akibatnya, Beranda bisa menulis
"4 dari 4 buku selesai" sementara lencana serinya masih "1 buku lagi".
Bila ya: syarat "setengah halaman dibaca" dilepas untuk status yang dipilih sendiri. Server harus mulai mencatat siapa
yang memilih status itu, karena sekarang status otomatis dan status pilihan tidak bisa dibedakan.

Yang tidak ditanyakan karena sudah terjawab:

| Hal | Jawaban | Sumber |
| :--- | :--- | :--- |
| "Seminggu" | Senin–Minggu | Baris hari di gambar 01, 12, 15, dan tulisan "Libur 1 hari" di sana |
| Hari libur menambah angka runtutan? | Tidak | Gambar 13: "Runtut 7 hari" pada 20 Des dan "Runtut 12 hari" pada 26 Des dengan libur 23 Des hanya cocok bila libur tidak dihitung |
| Perayaan lencana | Tidak ada layarnya, jadi tidak dibuat; lencana tampil di halaman Pencapaian | Gambar 09, 11, 22 |
| Target | 5/10/20/30/50, awal 20, terpisah dari runtutan | D52, gambar 14 |

Satu ketidakcocokan di data contoh gambar: "1.000 halaman" didapat 23 Des, padahal itu hari libur. Ini hanya data
rekaan; di aplikasi nyata lencana itu selalu jatuh pada hari membaca.

## 3. Kontrak API

### 3.1 Siapa menghitung apa

| Tugas | Tempat | Alasan |
| :--- | :--- | :--- |
| Halaman ini sudah dibaca; hari apa sekarang | Klien | Hanya klien yang tahu berapa lama halaman tampil, juga saat offline, dan di zona waktu mana |
| Gabungan halaman, runtutan, lencana, selesai | Server | Satu kebenaran untuk semua perangkat |
| Angka sementara saat offline | Klien | Jawaban server terakhir ditambah catatan yang belum terkirim (§5.7) |

Kiriman berupa **himpunan** halaman per (buku, hari), bukan jumlah. Server menggabungkannya, sehingga kiriman yang sama
boleh datang berapa kali pun, dari beberapa perangkat, dalam urutan apa pun. Tidak perlu `Idempotency-Key`.

### 3.2 `POST /api/reading` (`recordReading`)

```json
{ "book_id": 6, "day": "2026-12-26", "pages": [82, 83, 84] }
```

| Field | Aturan |
| :--- | :--- |
| `book_id` | id positif |
| `day` | `YYYY-MM-DD`, tanggal di tempat membaca. Paling awal 90 hari sebelum tanggal UTC sekarang, paling akhir tanggal di UTC+14 sekarang |
| `pages` | 1–500 angka, masing-masing 1–100.000; boleh berulang. Bila bukunya terlihat oleh pengguna: ≤ `page_count` |

* `204`: tersimpan, atau memang sudah ada.
* **Tidak pernah menjawab `404`.** Buku yang dihapus, privat milik orang lain, atau tidak pernah ada diperlakukan sama:
  diterima. Jadi bacaan offline tidak hilang bila bukunya sementara itu dihapus, dan jawabannya tidak membocorkan
  apakah buku itu ada.
* Karena itu `404` dari alamat ini pasti berarti servernya versi lama (§7.2): klien menyimpan antreannya.
* Paling banyak 2.000 halaman per pengguna per hari, dari semua buku. Lebih dari itu `422`, dan kirimannya tidak disimpan.
* Hanya `application/json`. Saat halaman ditutup, klien memakai `fetch` dengan `keepalive`; `sendBeacon` tidak perlu,
  karena antrean tetap ada di perangkat sampai dijawab.

### 3.3 `GET /api/achievements?today=2026-12-26` (`getAchievements`)

`today` wajib: tanggal lokal klien. Server menerima tanggal yang sedang berlaku di suatu tempat (UTC−12 sampai UTC+14).
Server tidak menyimpan zona waktu dan tidak butuh tzdata. Jawabannya `Cache-Control: no-store`.

```json
{
  "today": "2026-12-26",
  "goal": 20,
  "pages_today": 12,
  "goal_celebrated": false,
  "streak": 12,
  "longest_streak": 21,
  "week": ["read", "read", "rest", "read", "read", "read", "none"],
  "badges": [
    { "id": "first_book",  "earned_on": "2026-12-04", "current": 1,    "target": 1 },
    { "id": "streak_7",    "earned_on": "2026-12-20", "current": 7,    "target": 7 },
    { "id": "pages_1000",  "earned_on": "2026-12-24", "current": 1000, "target": 1000 },
    { "id": "series",      "earned_on": null,         "current": 3,    "target": 4 },
    { "id": "streak_30",   "earned_on": null,         "current": 12,   "target": 30 },
    { "id": "streak_100",  "earned_on": null,         "current": 12,   "target": 100 }
  ],
  "next_badge": "series",
  "series": { "name": "Juru Peta Selat", "next_book": { "id": 4, "title": "Mercu di Ujung Karang" } },
  "finished": null
}
```

| Field | Arti |
| :--- | :--- |
| `week` | Tepat 7 nilai, Senin–Minggu dari minggu yang memuat `today`. `read`; `rest` = libur di dalam runtutan sekarang; `none` = lainnya. Klien menggambar lingkaran "hari ini" bila nilainya `none` pada `today` |
| `badges` | Selalu enam, dengan urutan tetap ini. Setelah didapat, `current` = `target`. Sisanya `target - current`. Nama dan satuan ada di klien |
| `next_badge` | `null` bila semua sudah didapat |
| `series` | Seri untuk lencana `series`; `null` bila lencananya sudah didapat atau tidak ada seri yang memenuhi syarat. Dalam keadaan kedua, `target` lencananya `null` dan klien tidak menampilkan sisa |
| `finished` | Buku yang selesai dan belum dirayakan, lihat di bawah |

`finished`, untuk gambar 11:

```json
{ "book": { "…": "schema Book" }, "days": 9, "next_in_series": { "…": "schema Book" } }
```

* Hanya buku yang masih terlihat, dengan hari selesai paling lama 7 hari sebelum `today`; bila ada beberapa, yang terbaru.
* `days` bisa `null` (mulainya tidak diketahui): klien menulis "214 halaman" saja.
* `next_in_series`: buku pertama setelahnya menurut nomor seri yang belum selesai, atau `null`.

### 3.4 `PATCH /api/achievements` (`updateAchievements`)

Satu atau beberapa field; jawabannya `204`.

```json
{ "goal": 30 }
{ "goal_celebrated_on": "2026-12-26" }
{ "celebrated_book_id": 6 }
```

| Field | Aturan |
| :--- | :--- |
| `goal` | 5, 10, 20, 30, atau 50 |
| `goal_celebrated_on` | Batas yang sama dengan `day`. Hanya maju: tanggal yang lebih lama dari yang tersimpan diabaikan |
| `celebrated_book_id` | Buku yang tidak dikenal atau belum selesai diabaikan (`204`), supaya tidak membocorkan apa pun |

### 3.5 Galat

Memakai envelope yang ada, tanpa kode baru.

| HTTP | `code` | Kapan | Yang dilakukan klien untuk `recordReading` |
| :---: | :--- | :--- | :--- |
| 400 | `bad_request` | JSON rusak | Membuang kiriman itu |
| 401 | `unauthorized` | Sesi habis | Menyimpan, mengirim setelah masuk lagi |
| 403 | `origin_mismatch` | Origin salah | Menyimpan |
| 404 | `not_found` | Server lama | Menyimpan; mencoba lagi paling cepat satu jam kemudian |
| 413, 415 | seperti biasa | Badan > 8 KB, tipe salah | Membuang |
| 422 | `validation_failed` | `details.fields` menyebut `book_id`, `day`, `pages`, `today`, `goal`, … | `day` di masa depan: lihat §5.3. Lainnya: membuang |
| 5xx, jaringan | — | — | Menyimpan |

Contoh:

```json
{ "error": { "code": "validation_failed", "message": "Beberapa field tidak valid.",
  "details": { "fields": { "day": "harus antara 2026-09-27 dan 2026-12-27" } } } }
```

### 3.6 Alternatif yang ditolak

| Alternatif | Kenapa ditolak |
| :--- | :--- |
| Server menebak dari `PUT /progress` | Hanya posisi terakhir yang diantrekan saat offline, lompatan tidak bisa dibedakan dari membaca, dan harinya tidak diketahui |
| Menambah field di `PUT /progress` | Server lama menolak field asing dengan `422`, dan klien lalu membuang posisi bacanya. Kiriman posisi yang kalah dari perangkat lain juga dibuang, padahal bacaannya tetap terjadi |
| Mengirim jumlah ("+5 halaman") dengan kunci idempotensi | Butuh tabel kunci yang terus tumbuh, dan halaman yang sama di dua perangkat tetap terhitung dua kali |
| Mengirim log kejadian mentah | Data jauh lebih besar dan lebih pribadi (jam membaca), tanpa manfaat untuk gambar |
| Menyimpan zona waktu di akun | Perlu pengaturan baru, salah saat bepergian, dan server butuh tzdata |
| Semua aturan di klien | Lencana bisa berbeda di tiap perangkat dan hilang bersama perangkatnya |
| Satu baris per halaman | Aturannya sama, tetapi ±15× lebih banyak baris dan harus dipangkas berkala |
| Runtutan 7 hari berjalan | Tidak cocok dengan baris Senin–Minggu, dan sulit dijelaskan |

## 4. Tabel dan migrasi

Satu berkas, nomor BE-2 berikutnya yang bebas (sekarang `0108_achievements.sql`). Sudah dicoba di atas semua migrasi
yang ada dengan data contoh.

```sql
-- Pages read per day (PRD D52). day is the date where the user was. No reference to
-- the book: what was read stays when the book is deleted, and ids are never used again.
CREATE TABLE reading_days (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  book_id INTEGER NOT NULL,
  pages TEXT NOT NULL,                     -- sorted ranges: '82-93,97'
  page_count INTEGER NOT NULL CHECK (page_count > 0), -- number of pages in it
  PRIMARY KEY (user_id, day, book_id)
) WITHOUT ROWID;

-- What is known of a user and a book beyond single days. Also outlives the book.
CREATE TABLE book_reads (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL,
  pages_before INTEGER NOT NULL DEFAULT 0, -- 1..n count as read before days were recorded
  finished_day TEXT,                       -- never changes once set
  days INTEGER,                            -- from the first day to finished_day; NULL = unknown
  celebrated INTEGER NOT NULL DEFAULT 0 CHECK (celebrated IN (0, 1)),
  PRIMARY KEY (user_id, book_id)
) WITHOUT ROWID;

-- Rows are only ever added.
CREATE TABLE badges (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (user_id, badge)
) WITHOUT ROWID;

-- The allowed goals are checked by the server: a CHECK cannot be changed later.
ALTER TABLE users ADD COLUMN reading_goal INTEGER NOT NULL DEFAULT 20 CHECK (reading_goal > 0);
ALTER TABLE users ADD COLUMN goal_celebrated_day TEXT;

-- Readers of today. +7 hours: the date in western Indonesia; the real zone is unknown.
INSERT INTO book_reads (user_id, book_id, pages_before, finished_day, celebrated)
  SELECT user_id, book_id, page,
    CASE WHEN status = 'finished' THEN date(client_updated_at, '+7 hours') END,
    status = 'finished'
  FROM reading_progress WHERE status IN ('reading', 'finished');
```

Bila jawaban K1 "tidak", baris `finished` tidak ikut disalin.

**Penyalinan ulang (`0109_book_reads_again.sql`).** Migrasi 0108 di-deploy lebih dulu daripada aplikasi yang mencatat.
Supaya bacaan di antaranya tidak hilang untuk syarat 50% dan lencana buku, 0109 mengulang penyalinan itu: `pages_before`
diambil yang terbesar, `finished_day` diisi hanya bila masih kosong, dan yang baru diisi dianggap sudah dirayakan.
Berbeda dari 0108, buku berstatus selesai hanya diberi `finished_day` bila posisinya, yang sekarang atau yang disalin 0108,
sudah mencapai setengah buku, sama seperti syarat server. Buku yang hanya ditandai selesai tanpa dibuka jadi tidak memberi
lencana (K2). **Batasannya:** hanya posisi terakhir yang diketahui, jadi lompatan ke akhir buku sebelum aplikasi pencatat
terpasang tidak bisa dibedakan dari membaca, dan tetap dihitung selesai. `finished_day` yang sudah diisi 0108 tidak diubah.
Buku yang sudah punya catatan harian dilewati: posisinya bisa berasal dari lompatan, dan lencana yang salah tidak bisa
ditarik. `reading_days` dan `badges` tidak disentuh, jadi tidak ada halaman yang terhitung dua kali.

* **Kenapa tiga tabel:** hari, buku, dan lencana punya umur dan kunci yang berbeda. `badges` diperlukan karena lencana
  seri tidak bisa dihitung ulang setelah bukunya dihapus atau serinya berubah. Yang lain ikut disimpan di sana supaya
  janji "tidak pernah hilang" berlaku sama, juga bila aturannya diubah nanti.
* **Ukuran (diukur di SQLite):** 50 pengguna × 10 tahun, setiap hari 1–2 buku: 243.350 baris, 9 MB. Membaca seluruh
  3.650 hari satu pengguna: ±2 ms. Tidak perlu pembersihan.
* **Hapus pengguna:** semua ikut terhapus lewat `ON DELETE CASCADE`. **Hapus buku:** tidak ada yang berubah.
* **Judul tidak disimpan.** `book_id` milik buku yang tidak terlihat tidak pernah keluar lewat API.
* **Admin (D43):** tidak ada endpoint baru untuk melihat pencapaian orang lain.

### Penulisan di server

Paket baru `internal/achievement`. `recordReading`, dalam satu transaksi tulis: `auth.CheckUser`, baca baris hari itu,
gabungkan rentangnya, periksa batas 2.000, simpan, lalu `evaluate`. Bila tidak ada halaman baru, tidak ada yang ditulis;
ini dicek dulu lewat koneksi baca, seperti `progress.save`.

`evaluate(tx, user)` menandai buku yang baru selesai (§5.6), lalu menambah lencana yang syaratnya terpenuhi. Dipanggil:

1. setelah `recordReading`;
2. di `progress.save`, bila status yang tersimpan `finished` (posisi bisa sampai setelah catatan halaman);
3. di `getAchievements`, hanya bila hitungannya menemukan yang belum tersimpan: pengguna lama, metadata seri yang diubah,
   atau yang terlewat selama rollback. Selain itu `GET` tidak menulis.

## 5. Aturan hitung

### 5.1 Halaman yang dihitung (klien)

| Aturan | Angka | Alasan |
| :--- | :--- | :--- |
| Waktu tampil sebelum dihitung | **10 detik** | Halaman teks biasa butuh ±1 menit, membaca cepat ±15 detik, buku anak atau komik ±10 detik. Membalik untuk mencari 1–3 detik |
| Bila halaman sebelumnya (p−1) belum dihitung sejak buku dibuka | **20 detik** | Ini halaman pertama setelah membuka atau melompat. Mengintip sebentar tidak cukup |
| Waktu berhenti bila | tab tersembunyi, atau **60 detik** tanpa sentuhan, gulir, tombol, atau gerakan mouse | Buku yang ditinggal terbuka, juga lewat tengah malam, tidak membuat hari baru. Membaca lambat tidak dirugikan: halamannya sudah dihitung pada detik ke-10 atau ke-20 |
| Halaman dianggap tampil bila | ≥ 50% halaman terlihat, atau ia mengisi ≥ 50% layar | Halaman yang diperbesar juga dihitung |
| Beberapa halaman tampil sekaligus | Waktunya **dibagi rata** | Tiga halaman kecil perlu 30 detik. Memperkecil sampai 20 halaman terlihat tidak menghasilkan 20 halaman |
| Halaman yang sama, hari yang sama | Sekali | Himpunan per (hari, buku) |
| Halaman yang sama, hari lain | Dihitung lagi | Membaca ulang juga membaca |

Reader sekarang selalu bergulir; "mode halaman" adalah *fit-page* dengan tombol berikutnya. Keduanya memakai aturan yang
sama, dari `computeLayout` dan `visiblePages` yang sudah ada. Waktu tampil sebuah halaman dijumlahkan selama buku
terbuka, jadi bolak-balik antara dua halaman tidak mengulang dari nol. Pada pergantian hari, hitungannya mulai lagi.

**Batas kecurangan.** Tidak ada papan peringkat, jadi pencurang hanya menipu dirinya. Server cukup menjaga yang mustahil
dan ukuran database: `page_count`, 90 hari ke belakang, 500 halaman per kiriman, 2.000 per hari (±5,5 jam tanpa henti pada
10 detik per halaman). Server tidak memeriksa lamanya membaca.

| Kejadian | Hasil |
| :--- | :--- |
| Buka di hlm. 86, baca 40 detik per halaman sampai 97 | 12 halaman (86–97) |
| Buka buku, tutup setelah 8 detik | 0 |
| Lompat dari 10 ke 150, tutup setelah 5 detik | 0 dari lompatan |
| Lompat ke 150, baca 1 menit | 1 (hlm. 150); 11–149 tidak |
| Gulir cepat 50 halaman dalam 30 detik | 0 |
| Kemarin selesai di hlm. 97, hari ini mulai lagi di 97 dan membacanya 25 detik | 97 dihitung untuk hari ini juga |
| Baca 10–20 di ponsel, lalu 10–20 di laptop, hari yang sama | 11 |
| Laptop ditinggal terbuka semalaman | Tidak ada halaman untuk hari baru |

### 5.2 Mengirim

* Antrean di `localStorage`, `agam.reader.read.{userId}`: per hari, per buku, halaman yang `waiting` dan yang `sent`.
  `sent` hari ini tetap disimpan, supaya yang dibaca ulang tidak dihitung lagi; `sent` dari hari lain sampai jawaban
  pencapaian memuatnya.
* Bersama jawaban pencapaian disimpan `covered`: isi `sent` tepat sebelum jawaban itu diminta. Kartu = jawaban + `waiting` +
  `sent` di luar `covered`. Jadi angkanya tidak turun bila tab lain yang mengirim, atau bila koneksi putus setelah kiriman
  diterima dan sebelum jawabannya datang. Jawaban yang diterima satu tab langsung dipakai tab lain (event `storage`).
* Halaman ditulis ke antrean saat dihitung, sebelum dikirim. Dikirim paling sering tiap 60 detik, saat reader ditutup,
  saat tab disembunyikan, saat tersambung lagi, dan sebelum keluar akun (`beforeLeaving`).
* Setelah `204`, hanya halaman di kiriman itu yang dipindah; yang dibaca sementara itu tetap menunggu.
* Di `sync.ts`, antrean ini dikirim **sebelum** antrean per buku dan tidak bergantung pada `getDetail`, karena bukunya
  boleh sudah tidak ada. `dropPending` untuk buku yang hilang tidak menyentuhnya.
* `500` menahan kiriman itu saja; yang lain tetap dikirim, karena penyebabnya bisa satu buku. Kegagalan lain yang bukan
  penolakan menghentikan putarannya sampai percobaan berikutnya.
* Pencapaian dimuat setelah antreannya dikirim (ditunggu paling lama 4 detik), supaya angkanya tidak terhitung dua kali.
* Saat menyamakan data dan sebelum keluar akun, posisi dan catatan juga menunggu antrean ini paling lama 4 detik. Kiriman yang
  belum terjawab tetap berjalan sendiri dan tidak diulang selama itu.
* Masuk ke `pendingTotal` (satu per buku), `queueState`, dan `wipe`, supaya keluar akun memperingatkan pengguna dan data tidak terkirim
  untuk akun lain.

### 5.3 Hari, zona waktu, dan jam yang salah

`day` = tanggal lokal perangkat dari `serverNow()` pada saat halaman dihitung, lalu tidak pernah dihitung ulang.
Selisih jam dari `serverClock.ts` juga disimpan di perangkat, karena sekarang hilang saat aplikasi dibuka ulang offline.

| Kejadian | Hasil |
| :--- | :--- |
| Baca 23.50–00.10 WIB | Terbagi ke dua hari |
| Baca offline Senin–Rabu, tersambung Sabtu | Masuk ke Senin–Rabu; runtutan dihitung ulang; tanggal lencana hanya untuk yang belum tersimpan (§5.6) |
| Pindah WIB → WIT | Hari lampau tetap; hari baru mengikuti jam setempat |
| Terbang ke timur melewati garis tanggal, satu tanggal terlewat | Memakai jatah libur minggu itu |
| Terbang ke barat, tanggal yang sama dua kali | Satu hari. Bila sudah ada catatan "besok", runtutan dihitung sampai catatan itu |
| Dua perangkat dengan zona berbeda | Masing-masing memakai tanggalnya; halaman yang sama bisa masuk dua hari. Diterima |
| Jam perangkat salah, pernah online | Dikoreksi dengan selisih yang tersimpan |
| Jam maju, belum pernah online | Server menolak `day` di masa depan (`422`). Klien mempelajari jam dari header `Date`, mengganti hari itu dengan hari ini **di antrean**, baru mengirim lagi. Aman, karena yang ditolak tidak pernah tersimpan |
| Jam mundur, belum pernah online | Masuk ke tanggal yang salah itu, atau dibuang bila lebih dari 90 hari. Diterima; jarang |

### 5.4 Runtutan

Hari **membaca** = sedikitnya satu halaman. Target tidak berpengaruh.

> Runtutan = banyaknya hari membaca dalam rentang hari terpanjang yang berakhir hari ini, dengan paling banyak satu hari
> bolos di setiap minggu Senin–Minggu.

* Hari ini yang belum dibaca bukan bolos sampai harinya lewat.
* Hari sebelum runtutan mulai bukan bolos.
* `longest_streak` = nilai terbesar yang pernah dicapai dengan aturan yang sama.
* Dengan definisi ini, menambah hari membaca (kiriman terlambat) tidak pernah menurunkan angka. Versi "putus lalu mulai
  dari nol" tidak punya sifat itu, jadi ditolak.

| Kejadian | Runtutan |
| :--- | :--- |
| Gambar 12: 14–22 Des dibaca, Rab 23 libur, 24–26 dibaca | 12; pada 20 Des 7 |
| Membaca Sen, Rab, Jum; bolos Sel dan Kam | Jumat: 2 (Rab, Jum), karena rentangnya mulai setelah Selasa |
| Membaca sampai Sab, bolos Min dan Sen, baca Sel | Tetap jalan: dua bolos di dua minggu |
| Membaca sampai Min, bolos Sen dan Sel, belum baca Rab | 0 |

Hitungan: satu kali jalan maju dari hari pertama, O(jumlah hari). Prototipenya sudah dicocokkan dengan hitungan kasar
pada 20.000 riwayat acak: runtutan kini, terpanjang, dan sifat "tidak pernah turun" semuanya cocok.

### 5.5 Target

Satu angka di akun, berlaku untuk semua perangkat. Keberhasilan target di hari lampau tidak ditampilkan di gambar mana
pun, jadi tidak disimpan, dan mengubah target tidak memengaruhi apa pun yang lampau. Untuk hari ini, target baru berlaku
langsung:

* diturunkan sampai sudah tercapai: kartunya menjadi "Target hari ini tercapai", dan klien langsung menandai hari itu
  sudah dirayakan, supaya mengubah angka tidak memicu perayaan;
* dinaikkan setelah perayaan: kartunya kembali "20 dari 30", tetapi hari itu tidak dirayakan lagi.

Mengubah target butuh koneksi. Saat offline tombolnya nonaktif.

### 5.6 Buku selesai dan lencana

**Selesai dibaca** = status `finished` **dan** halaman berbeda yang tercatat, ditambah halaman 1..`pages_before`, mencapai
**50%** `page_count`, **dan** ada sedikitnya satu hari tercatat untuk buku itu. Tanggalnya hari tercatat terakhir. Hanya
sekali per buku; membaca ulang tidak mengubahnya. Baris lama dari migrasi (K1) sudah selesai tanpa syarat ini.

Kenapa 50%: melompat ke halaman terakhir membuat status `finished` secara otomatis, tetapi hanya mencatat satu halaman.
Lampiran, indeks, dan bab yang dilewati tidak boleh menggagalkan buku yang memang dibaca. Kenapa bukan "halaman terakhir
harus dihitung": halaman terakhir sering kosong dan ditutup sebelum 20 detik.

`days` = hari selesai − hari pertama tercatat + 1; `null` bila `pages_before` > 1.

| Lencana | Syarat | `current` / `target` |
| :--- | :--- | :--- |
| `first_book` Buku pertama | Satu buku selesai dibaca | 0 / 1 |
| `streak_7` Runtut 7 hari | `longest_streak` ≥ 7 | runtutan kini / 7 |
| `pages_1000` 1.000 halaman | Jumlah halaman semua hari ≥ 1.000 | jumlah / 1.000 |
| `series` Satu seri tamat | Semua buku yang terlihat dari satu seri dengan ≥ 2 buku selesai dibaca | selesai / jumlah buku |
| `streak_30` Runtut 30 hari | `longest_streak` ≥ 30 | runtutan kini / 30 |
| `streak_100` Runtut 100 hari | `longest_streak` ≥ 100 | runtutan kini / 100 |

* **Tanggal didapat:** hari saat syaratnya tercapai menurut catatan, bukan hari pengiriman. Setelah tersimpan, tidak berubah.
* **Seri yang ditampilkan:** sisa buku paling sedikit; bila sama, yang selesai paling banyak, lalu nama.
  `next_book` = buku belum selesai dengan nomor terkecil. "Tinggal {judul}." hanya bila sisanya satu, selain itu "N buku lagi".
* **Berikutnya:** lencana yang belum didapat dengan `current / target` terbesar; bila sama, urutan tabel. Cocok dengan
  gambar 12 (3/4 mengalahkan 12/30) dan gambar 08 (semua nol: "Buku pertama").
* **Buku privat atau dihapus:** tidak dihitung di seri, dan judulnya tidak muncul. Lencana yang sudah didapat tetap.
  Seri yang bertambah bukunya setelah tamat juga tidak mencabut lencana.

### 5.7 Offline

Klien menyimpan jawaban `getAchievements` terakhir per akun (dihapus saat keluar). Kartu offline = jawaban itu, dimajukan
hari demi hari sampai hari ini dengan catatan yang belum terkirim: halaman hari ini ditambah yang menunggu, dan runtutan
dimajukan dengan aturan §5.4. `streak` dan `week` cukup untuk itu, karena jatah libur hanya bergantung pada minggu berjalan.

Aturan runtutan jadi ada di Go dan TypeScript. Keduanya diuji dengan berkas yang sama, `testdata/streaks.json`.
Sebelum tersambung, bacaan perangkat lain belum terlihat; angkanya dikoreksi begitu tersambung. Lencana tidak dihitung offline.

### 5.8 Perayaan

* Ditampilkan di Beranda, seperti latar gambar 09 dan 11. Bila keduanya menunggu, buku dulu; target pada kunjungan Beranda berikutnya.
* Ditandai (`PATCH`) saat **ditampilkan**, bukan saat ditutup, dan diingat juga di perangkat. Tanpa koneksi, tandanya
  diantrekan. Dua perangkat bisa sama-sama merayakan hanya bila keduanya membuka Beranda sebelum tandanya sampai.
* Satu kunjungan = sejak Beranda dibuka, atau sejak aplikasinya tampil lagi. Paling banyak satu perayaan per kunjungan, dan
  tidak ada bila pengguna sudah mengetuk, menggulir, atau menekan tombol sebelum jawabannya datang: ia menunggu kunjungan berikutnya.
* Saat tersambung hanya memakai jawaban server dari kunjungan itu, tanpa catatan yang belum terkirim. Offline: hanya target.
* Tiap tanda dikirim sendiri. Yang gagal dikirim lagi bersama catatan bacaan (saat tersambung, sebelum keluar akun) atau pada kunjungan berikutnya; yang ditolak (`422`) tidak dikirim lagi, dan
  dihapus bila tanggalnya belum terjadi (jam perangkat sempat maju).
* Batasan: bila jawaban `POST /api/reading` selalu hilang tetapi `GET` berhasil, halaman yang sudah dihitung server masih
  dianggap menunggu. Target lalu bisa dirayakan offline padahal belum tercapai.
* Bila angkanya diturunkan, aplikasi menanyakan dulu halaman hari ini ke server, karena yang tampil bisa lebih lama.
* Target: hanya untuk hari ini. Buku: paling lama 7 hari setelah selesai, supaya kiriman lama tidak dirayakan terlambat.
* Dari gambar 11 tidak ada layar untuk buku tanpa buku berikutnya. Bagian "Berikutnya di seri ini" dan tombolnya hilang
  bila `next_in_series` `null`, menyisakan satu tombol tutup. Perlu dilihat pemilik di PR 6.
* "8 lagi, sampai halaman 94 di …" dihitung klien dari buku pertama di "Lanjutkan membaca". Bila melewati akhir buku,
  cukup "8 lagi."

### 5.9 Pengguna lama

| Data | Saat rilis |
| :--- | :--- |
| Buku selesai | Dari status `finished` (K1); tanggalnya perkiraan, dianggap sudah dirayakan |
| Buku yang sedang dibaca | Halaman 1 sampai posisi sekarang dianggap sudah dibaca, **hanya** untuk syarat 50%. Perayaannya tanpa "dalam N hari" |
| "Buku pertama", "Satu seri tamat" | Langsung ada bila syaratnya sudah terpenuhi |
| Halaman hari ini, runtutan, terpanjang, "1.000 halaman" | Dari nol. Posisi terakhir tidak mengatakan kapan halaman dibaca |
| Target | 20 |

## 6. PR dan test

Kontrak disetujui pemilik dulu; PR 1 berlabel `contract-change`. Tiap PR bisa di-merge sendiri.

| PR | Isi | Test utama |
| :--- | :--- | :--- |
| 1. Kontrak | `api/paths/achievements.yaml`, skema, contoh, bundel, tipe klien, mock MSW; `api-conventions.md` §7; PRD D52 dan §3.B (catatan angka tetap ada setelah buku dihapus) | `redocly lint`, `make api-check` |
| 2. Server: mencatat | Migrasi, gabungan rentang, `recordReading` | Kiriman ulang, dua perangkat, urutan terbalik, 50 kiriman bersamaan; batas `day`, `pages`, dan 2.000; buku dihapus, privat, dan tidak ada dijawab sama; hapus buku dan hapus pengguna |
| 3. Server: menghitung | Runtutan, lencana, selesai, `getAchievements`, `updateAchievements`, panggilan dari `progress.save` | `testdata/streaks.json` termasuk kasus gambar; riwayat acak dibanding hitungan kasar dan sifat tidak pernah turun; lompat ke akhir tidak menyelesaikan buku; posisi dulu atau catatan dulu; lencana tetap setelah buku dihapus, privat, atau pindah seri; migrasi dari data lama; `privateProbes` untuk ketiga operasi |
| 4. Klien: mencatat | Penghitung waktu halaman, antrean, `sync.ts`, `leave.ts`, `wipe.ts`, selisih jam tersimpan | Semua baris §5.1 dan §5.3 dengan jam palsu; jawaban hilang lalu kirim ulang; tab lain; ganti akun; `404` server lama tidak membuang apa pun |
| 5. Klien: tampilan | Kartu di Beranda, halaman Pencapaian, ubah target, keadaan offline | Komponen dan `streaks.json` di TypeScript; browser 320 px, gelap, desktop; dibandingkan dengan gambar 08, 10, 12–16 |
| 6. Klien: perayaan | Target dan buku selesai, penanda; kode pratinjau dihapus | Sekali per hari dan per buku, dua perangkat; ujung ke ujung: baca offline, sambung, angka benar, tidak berulang |

Urutan: 1 → 2 → 3, dan 4 setelah 2. PR 4 sebaiknya dirilis sesegera mungkin, karena hari yang tidak tercatat tidak bisa
diisi belakangan. PR 5 dan 6 menunggu Beranda (AB-059). Bundel awal sudah di batas 200 KB: penghitung waktu ikut bundel
reader, halaman Pencapaian dan perayaan dimuat saat dibuka.

## 7. Risiko

### 7.1 Yang perlu diawasi

| Risiko | Penanganan |
| :--- | :--- |
| 10/20 detik terasa salah untuk komik atau buku teknis | Angkanya konstanta di klien; bisa diubah tanpa migrasi atau perubahan kontrak |
| Aturan runtutan di dua bahasa berbeda hasil | Berkas test bersama; server selalu menang begitu tersambung |
| `localStorage` penuh atau diblokir | Catatan hidup selama tab terbuka dan tetap dikirim; hilang bila tab ditutup offline. Sama seperti posisi baca |
| Keluar akun sebelum terkirim | Ikut di peringatan "belum terkirim" yang sudah ada |
| Backup database dipulihkan ke keadaan lama | Hari setelah backup hilang, karena perangkat sudah membuang yang terkirim. Diterima |
| `book_id` buku terhapus tetap tersimpan | Hanya angka, tidak keluar lewat API; hilang bersama akunnya. Dicatat di PRD |
| Posisi lama didapat dari lompatan | `pages_before` bisa terlalu besar; hanya memengaruhi buku yang dibuka sebelum aplikasi pencatat terpasang. Lompatan ke akhir buku dalam masa itu dihitung selesai dan bisa memberi lencana |

### 7.2 Versi yang berbeda dan rollback

| Keadaan | Hasil |
| :--- | :--- |
| Klien lama, server baru | Tetap berjalan, tetapi bacaannya tidak tercatat sampai aplikasinya diperbarui |
| Klien baru, server lama | `404`: kartu pencapaian disembunyikan, catatan menunggu di perangkat sampai 90 hari |
| Rollback server | Server lama tetap bisa start; tabel dan kolom baru diabaikan. Hapus buku dan hapus pengguna tetap benar. Setelah kembali ke versi baru, antrean terkirim dan `getAchievements` melengkapi lencana. Yang bisa hilang: buku yang selesai lalu dihapus selama rollback |
| Rollback klien saja | Antrean tetap di perangkat dan terkirim setelah versi baru kembali, selama pengguna tidak keluar akun |

Tambahkan satu paragraf tentang ini di bagian Rollback `docs/deploy-railway.md`.
