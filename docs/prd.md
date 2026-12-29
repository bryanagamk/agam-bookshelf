# PRD: Agam Bookshelf — Modern Single-Service PDF Library

> **Versi:** 2.3 · **Diperbarui:** 2026-12-24
> **Perubahan dari v1:** hanya mendukung **PDF**; tambah fitur **bookmark, highlight & notes** (termasuk anotasi publik dan export/import Markdown); keputusan teknis terbuka dikunci (lihat §7).
> **Perubahan v2.1:** aturan duplikat, PDF berpassword, hapus buku/user, import parsial, display name, durasi session, angka batas, domain production (D17–D25).
> **Perubahan v2.2:** hasil wawancara sebelum Wave 2: target pengguna, API key Google Books, warna highlight terakhir, batas import 5 MB, pengingat ganti password (D26–D34).
> **Perubahan v2.3:** OPDS (§3.F) dibatalkan (D37).

---

## 1. Ringkasan Eksekutif
* **Nama Produk (Working Title):** Agam Bookshelf
* **Tujuan:** Membangun perpustakaan **PDF** pribadi dalam bentuk **1 aplikasi (single container)** yang sangat ringan, responsif di *desktop* dan *mobile*, mendukung sinkronisasi posisi baca, **bookmark, highlight, dan notes**, serta aman di-*deploy* di Railway dengan biaya serendah mungkin.
* **Target pengguna:** teman atau komunitas, **10–30 orang** di tahun pertama. Akun dibuat oleh admin, atau oleh penggunanya sendiri lewat link undangan dari admin; tidak ada pendaftaran terbuka.
* **Out of Scope:**
  * Format selain PDF (`.epub`, `.cbz`, `.mobi`, dll.).
  * Email delivery / *Send to Kindle*.
  * Konversi format (`ebook-convert` / Calibre CLI).
  * Database server terpisah (PostgreSQL/MySQL).
  * Rendering PDF di server (cover dirender di *client*).
  * Highlight berbasis area/kotak untuk PDF hasil scan (hanya seleksi teks).
  * Akses dari aplikasi e-reader lewat OPDS (D37), termasuk sinkronisasi anotasinya.

---

## 2. Arsitektur & Tech Stack (1 Servis Tunggal)

| Layer | Teknologi | Alasan Pemilihan |
| :--- | :--- | :--- |
| **Backend & HTTP Server** | **Golang** (`net/http` + Chi) | *Single static binary*, *cold start* instan, *idle memory* ~15–40 MB RAM. |
| **Frontend (SPA)** | **Vite + React + TypeScript + Tailwind CSS** | Di-build jadi file statis lalu di-*bundle* ke binary Go via `go:embed`. Tidak ada Node.js di produksi. |
| **PDF Rendering** | **pdf.js** (di browser) | Reader, text layer untuk highlight, dan render cover halaman 1 saat upload. |
| **Database** | **SQLite** via **`modernc.org/sqlite`** (pure Go, mode `WAL` + `FTS5`) | *In-process*, tanpa CGO sehingga build static & image kecil. FTS5 untuk pencarian buku dan anotasi. |
| **Backup Database** | **Litestream** | Replikasi WAL SQLite ke Cloudflare R2 di *background*. |
| **Object Storage (PDF & Cover)** | **Cloudflare R2** (S3-compatible) | Menyimpan file PDF dan *cover* di luar Railway; egress R2 gratis. |

### Alur Data File
* **Upload:** Browser meminta *presigned PUT* → upload langsung ke R2 → memanggil `complete` → server membaca objek dari R2 secara *streaming* untuk menghitung SHA-256, jumlah halaman, dan metadata PDF Info. RAM server tetap kecil. (Butuh konfigurasi CORS di bucket R2.)
* **Baca & Download:** Server memeriksa autentikasi lalu **redirect 302 ke *presigned GET*** R2 (TTL 15 menit). HTTP Range request (dipakai pdf.js) berjalan langsung ke R2.

---

## 3. Kebutuhan Fungsional

### A. Autentikasi & Hak Akses
* **Login / Logout:** **Session cookie** opaque (`HttpOnly`, `Secure`, `SameSite=Lax`) yang disimpan di tabel `sessions` sehingga bisa di-*revoke*. Password di-hash dengan **argon2id**.
* **Masa berlaku session:** **7 hari *sliding*** — diperpanjang otomatis setiap kali dipakai; logout otomatis setelah 7 hari tidak aktif. Ganti/reset password mencabut semua session lain.
* **Role-Based Access:**
  * `admin`: upload, edit metadata, hapus buku, kelola user, **hapus anotasi publik milik siapa pun**, dan **melihat aktivitas tiap user** (D43).
  * `contributor`: semua hak `reader`, ditambah upload buku serta edit dan hapus **buku yang ia upload sendiri** (D39). Ditunjuk oleh admin.
  * `reader`: lihat katalog, unduh PDF yang diizinkan admin (D40), baca di *web reader*, kelola rak, progres baca, bookmark, highlight, dan notes miliknya.
* **Bootstrap Admin:** Akun admin pertama dibuat otomatis saat startup jika tabel `users` kosong (dari `ADMIN_EMAIL` & `ADMIN_PASSWORD`).
* **Link undangan:** Admin membuat link sekali pakai yang berlaku **7 hari**. Yang membukanya mengisi email, nama, dan kata sandinya sendiri, lalu langsung masuk sebagai `reader`. Undangan yang belum dipakai bisa dibatalkan.
* **Rate limit login:** 5× gagal per IP → dikunci **15 menit** (HTTP 429).
* **Pengingat ganti password:** user yang password-nya dibuat atau di-reset admin melihat saran untuk menggantinya. Saran bisa dilewati dan hilang setelah password diganti.
* **Display name:** nama yang tampil di anotasi publik. Default diambil dari bagian depan email; bisa diubah oleh **user sendiri** (halaman profil) maupun **admin**.
* **Hapus user:** semua data milik user (session, progres, shelf, bookmark, highlight, notes — **termasuk anotasi publik**) ikut terhapus permanen. Admin terakhir tidak dapat dihapus atau diturunkan rolenya.

### B. Manajemen Buku & Upload (PDF saja)
* **Upload PDF:** Satu atau banyak file sekaligus (*drag & drop*). Validasi ekstensi dan *magic bytes* (`%PDF-`); file non-PDF ditolak.
* **PDF berpassword:** PDF yang membutuhkan *user password* untuk dibuka **ditolak saat upload** dengan pesan jelas. PDF yang hanya memiliki *owner password* (batasan print/copy) tetap diterima.
* **Metadata Otomatis:**
  * Judul, penulis, subjek/kata kunci dari **PDF Info dictionary / XMP** jika tersedia; *fallback* ke nama file yang dibersihkan.
  * Penerbit, tahun terbit, nama seri, nomor seri, dan bahasa juga dibaca dari PDF bila tercantum di sana (D47).
  * **Jumlah halaman** dan **SHA-256** file dihitung server saat `complete`.
  * **Cover:** dirender di **browser** (halaman 1 via pdf.js → JPEG, maks. lebar 600px) lalu diunggah ke R2.
* **Deteksi Duplikat:** Jika SHA-256 sudah ada di koleksi, file **dilewati otomatis** dan UI menampilkan status "sudah ada" beserta link ke buku tersebut. File lain dalam batch yang sama tetap diproses.
* **Edit Metadata Manual:** Judul, deskripsi, penulis, tag, seri & nomor urut seri, ISBN, penerbit, tahun, bahasa, serta ganti *cover*.
* **Hapus Buku:** Dialog konfirmasi menampilkan **dampak penghapusan** (jumlah anotasi dan jumlah user terdampak, jumlah shelf yang memuat buku). Setelah dikonfirmasi, buku, file R2, cover, progres, dan seluruh anotasi semua user terhapus permanen. Catatan halaman yang sudah dibaca tetap ada, supaya angka pencapaian tidak berkurang (D52): yang disimpan hanya nomor bukunya, bukan judulnya, dan ikut terhapus bersama akunnya.
* **Fetch Info:** Tombol di form edit yang memanggil **Google Books** (utama, bila API key diisi) / **Open Library** (*fallback*) berdasarkan ISBN atau judul+penulis. Hasil ditampilkan sebagai kandidat; user memilih field yang diterapkan, termasuk saran tag.
* **Info otomatis saat upload:** Buku baru langsung memakai info dari sumber yang sama (Google Books dulu, Open Library hanya bila tidak ada di Google), bila ISBN-nya sama atau judul dan penulisnya cocok. Bila tidak ditemukan, metadata PDF dibiarkan apa adanya. Paper dengan DOI (di nama file, metadata, atau halaman pertama) lebih dulu dicari di **Crossref**; nama jurnalnya menjadi tag.
* **Download:** User dapat mengunduh file PDF asli bila admin mengizinkannya untuk buku itu (D40).
* **Kelola koleksi (admin):** Tabel semua buku di `/admin/books` dengan pencarian, filter, dan pilihan banyak baris: izinkan atau matikan unduhan, dan hapus buku, sekaligus.

### C. Web Reader & Sinkronisasi Progres
* **PDF Reader (pdf.js):**
  * Navigasi halaman (tombol, keyboard, swipe), lompat ke halaman tertentu, outline/daftar isi PDF jika ada.
  * *Zoom*, *fit-to-width*, *fit-to-page*.
  * Mode tampilan *Light*, *Sepia*, *Dark* (filter warna pada canvas).
  * Render *lazy* per halaman agar PDF ratusan halaman tetap lancar.
* **Sync Progres Baca:** Menyimpan nomor halaman, persentase (`0–100%`), dan `status` (`unread`, `reading`, `finished`) secara *debounced* (maks. 1 request / 5 detik dan saat ganti halaman), *flush* via `sendBeacon` saat tab ditutup. Konflik antar-device: *last-write-wins* berdasarkan waktu di client. Status otomatis menjadi `reading` saat progres > 0% dan `finished` saat **≥ 99%**, kecuali status di-set manual oleh user. Saat dibuka, reader melanjutkan dari halaman terakhir.

### D. Bookmark, Highlight & Notes *(baru)*
* **Bookmark:**
  * Tandai halaman dengan satu klik (ikon di toolbar reader), label opsional.
  * Satu bookmark per halaman per user; daftar bookmark tersedia di panel samping dan bisa diklik untuk lompat.
* **Highlight:**
  * Dibuat dengan **memblok teks** pada text layer pdf.js (dibulatkan ke kata utuh), lalu menekan satu tombol **Tandai** yang memakai **warna terakhir**. Warna bisa diganti sesudahnya.
  * **4 pilihan warna:** kuning (awal), hijau, biru, merah.
  * Disimpan sebagai: nomor halaman, kutipan teks, dan daftar koordinat *rect* yang **dinormalisasi (0–1) terhadap ukuran halaman** sehingga posisinya tetap tepat di semua level *zoom* dan ukuran layar.
  * PDF tanpa text layer (hasil scan) tidak bisa di-highlight; UI menampilkan info yang jelas.
  * Highlight bisa diubah warnanya atau dihapus.
* **Notes:**
  * **Note pada highlight:** komentar yang melekat pada sebuah highlight.
  * **Note halaman:** catatan berdiri sendiri pada halaman tertentu (tanpa highlight).
  * Teks polos dengan dukungan Markdown sederhana (tebal, miring, list, link), maksimal **10.000 karakter** per note.
* **Visibilitas (Privat + Publik):**
  * Default **privat** — hanya pemiliknya dan admin yang bisa melihat (D43).
  * User dapat menandai highlight atau note halaman sebagai **publik**. Note yang melekat pada highlight **mengikuti visibilitas highlight-nya**.
  * Anotasi publik terlihat oleh **semua user yang login** sebagai layer terpisah di reader yang bisa di-*toggle* (**awalnya mati**, pilihan diingat), lengkap dengan nama pemilik. Anotasi publik orang lain bersifat *read-only*.
  * **Admin** dapat menghapus anotasi publik milik siapa pun (moderasi).
  * Bookmark selalu privat (pemiliknya dan admin, D43).
* **Panel Anotasi di Reader:** Tab *Bookmark*, *Highlight & Notes*, dan *Publik*; diurutkan per halaman; klik untuk lompat ke posisi.
* **Halaman "Anotasi":** Ringkasan buku yang punya anotasi milik user, dengan jumlah bookmark, highlight, dan catatannya. Klik buku membuka halaman detail berisi semuanya, beserta export. **Pencarian teks (FTS5)** pada kutipan dan isi note serta filter (warna, tipe) tetap lintas buku.
* **Export Markdown:**
  * Per buku, user mengunduh semua highlight & notes **miliknya** sebagai file `.md` yang mudah dibaca manusia.
  * File menyertakan *front-matter* YAML (versi format, judul buku, **SHA-256 file PDF**, waktu export) dan data posisi (halaman, warna, *rect*) dalam komentar HTML tersembunyi per anotasi, sehingga bisa di-import kembali. Format detail didefinisikan di §4.1.
* **Import Markdown (berbagi antar-user):**
  * User mengunggah file `.md` hasil export (dari dirinya atau user lain).
  * Buku tujuan dicocokkan melalui **SHA-256**; import ditolak jika buku dengan hash tersebut tidak ada di koleksi.
  * Mode **merge**: anotasi yang identik (halaman + kutipan/rect + isi sama) dilewati; sisanya ditambahkan sebagai **milik pengimpor dengan visibilitas privat**.
  * **Import parsial:** item yang valid tetap disimpan; item yang error (mis. halaman di luar jangkauan, rect tidak valid) dilewati dan dilaporkan per item. Seluruh item valid disimpan dalam satu transaksi.
  * Alur: upload file → **pratinjau (dry-run)** dengan ringkasan ditambahkan / dilewati (duplikat) / gagal → konfirmasi → simpan.
  * Batas ukuran file import **5 MB**; isi divalidasi ketat (tidak ada HTML/script yang dieksekusi).

### E. Katalog, Pencarian & Organisasi
* **Tampilan Katalog:** Grid *cover* (tampilan awal) dan *list view*, *sorting* (terbaru, judul A–Z, terakhir dibaca, nomor seri; saat satu seri dibuka, nomor seri menjadi urutan bawaan, D46), filter rating/bahasa/tag/penulis/penerbit/seri (D42), badge progres di cover, serta bagian "Lanjutkan membaca".
* **Pencarian Cepat:** Query FTS5 (*prefix match*, diurutkan menurut kolom yang cocok: judul, lalu penulis/seri/tag, lalu deskripsi; tanpa statistik buku lain (D48)) berdasarkan judul, deskripsi, penulis, seri, dan tag.
* **Rak Buku Virtual (Shelves):** User membuat *custom shelves*; shelf dapat dijadikan publik (*read-only* bagi user lain).
* **Ulasan:** Rating 1–5 dan komentar di halaman detail buku, ditulis user selain admin dan terbaca semua user yang login (D41).

### G. Mode Offline (PWA, D44)
* **Aplikasi:** bisa dipasang di layar utama dan terbuka tanpa internet.
* **Simpan untuk offline:** tombol di detail buku untuk semua user. Buku yang disimpan bisa dibuka dan dibaca penuh tanpa internet, dan user bisa berpindah antar buku yang tersimpan.
* **Sinkronisasi:** progres, highlight, note, dan bookmark yang dibuat saat offline tersimpan di perangkat dan dikirim saat online lagi.
* **Buku offline:** daftar buku yang tersimpan beserta ukurannya, dan bisa dihapus dari perangkat. Data di server tidak terpengaruh.
* **Mudah dikenali (D45):** di Katalog, "Lanjutkan membaca", dan isi rak, buku yang tersimpan ditandai dengan tulisan, bukan ikon saja. Halaman Anotasi tidak memakainya, karena butuh internet. Halaman Rak otomatis berisi rak "Offline" dengan semua buku yang tersimpan di perangkat itu, dan rak ini bisa dibuka tanpa internet. Raknya hanya ada di perangkat, jadi tidak muncul di perangkat atau pengguna lain.
* **Butuh internet:** pencarian katalog, rak selain rak "Offline", unggah, edit, dan halaman admin.

### F. Konektivitas E-Reader (OPDS): dibatalkan (D37)
> Tidak dikerjakan. Rancangannya disimpan bila suatu saat dibutuhkan.

* **Endpoint `/opds`:** Feed XML **OPDS 1.2** dengan HTTP Basic Auth: buku terbaru, per penulis, per tag, per seri, per shelf, dan pencarian (OpenSearch). Link akuisisi PDF via redirect *presigned GET*. Anotasi tidak termasuk di OPDS.

---

## 4. Skema Database (SQLite + FTS5)

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,             -- argon2id
  role TEXT NOT NULL DEFAULT 'reader' CHECK (role IN ('admin','contributor','reader')),
  password_change_suggested INTEGER NOT NULL DEFAULT 0, -- saran ganti password (D27)
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                     -- hash dari token cookie
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Link undangan (D38); baris dihapus setelah dipakai, dibatalkan, atau kedaluwarsa
CREATE TABLE invitations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- PDF-only: 1 buku = 1 file, sehingga tabel book_files dihapus
CREATE TABLE books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  isbn TEXT DEFAULT '',
  publisher TEXT DEFAULT '',
  published_year INTEGER,
  language TEXT DEFAULT 'id',
  series TEXT DEFAULT '',
  series_index REAL,
  storage_key TEXT NOT NULL,               -- key PDF di R2
  file_size_bytes INTEGER NOT NULL,
  file_sha256 TEXT UNIQUE NOT NULL,        -- deteksi duplikat & pencocokan import anotasi
  page_count INTEGER NOT NULL,
  cover_key TEXT DEFAULT '',               -- key cover di R2
  authors_text TEXT DEFAULT '',            -- denormalisasi untuk FTS (dikelola service layer)
  tags_text TEXT DEFAULT '',               -- denormalisasi untuk FTS (dikelola service layer)
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL, -- D39; NULL = hanya admin yang mengelola
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE authors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE book_authors (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, author_id)
);

CREATE TABLE tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE book_tags (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, tag_id)
);

CREATE TABLE reading_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL DEFAULT 1,
  percentage REAL DEFAULT 0 CHECK (percentage BETWEEN 0 AND 100),
  status TEXT DEFAULT 'unread' CHECK (status IN ('unread','reading','finished')),
  client_updated_at DATETIME NOT NULL,     -- dasar last-write-wins
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, book_id)
);

CREATE TABLE shelves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, name)
);

CREATE TABLE shelf_books (
  shelf_id INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  PRIMARY KEY (shelf_id, book_id)
);

-- ===== Anotasi =====
CREATE TABLE bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  label TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, book_id, page)
);

CREATE TABLE highlights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  color TEXT NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow','green','blue','red')),
  quote TEXT NOT NULL,                     -- teks yang di-highlight
  rects TEXT NOT NULL,                     -- JSON: [[x,y,w,h], ...] dinormalisasi 0–1
  is_public INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_highlights_book_page ON highlights(book_id, page);
CREATE INDEX idx_highlights_public ON highlights(book_id, is_public);

CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  highlight_id INTEGER REFERENCES highlights(id) ON DELETE CASCADE, -- NULL = note halaman
  page INTEGER NOT NULL,
  body TEXT NOT NULL,                      -- Markdown sederhana
  is_public INTEGER NOT NULL DEFAULT 0,    -- diabaikan jika highlight_id terisi (ikut highlight)
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_notes_book_page ON notes(book_id, page);
CREATE UNIQUE INDEX idx_notes_one_per_highlight ON notes(highlight_id) WHERE highlight_id IS NOT NULL;

-- ===== Penghapusan objek yang tertunda =====
-- Key dicatat di transaksi yang menghapus rujukan terakhirnya, dan dihapus setelah objeknya hilang dari R2.
CREATE TABLE storage_deletions (
  key TEXT PRIMARY KEY,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ===== Sesi upload =====
CREATE TABLE uploads (
  id TEXT PRIMARY KEY,                     -- UUID
  -- NULL if the user was deleted: the objects still have to be cleaned up.
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  has_cover INTEGER NOT NULL,              -- a cover was announced
  attempts INTEGER NOT NULL DEFAULT 0,     -- extractions that hit a resource limit or killed the server
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX uploads_expires_at ON uploads(expires_at);
CREATE INDEX uploads_user_id ON uploads(user_id);

-- ===== Full-Text Search (external content) =====
-- Disinkronkan oleh service layer dalam transaksi yang sama dengan penulisan tabel sumber.
CREATE VIRTUAL TABLE books_fts USING fts5(
  title, description, authors_text, tags_text, series,
  content='books', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2',
  prefix='1 2'
);

-- Pencarian di halaman "Semua Anotasi" (kutipan highlight + isi note)
CREATE VIRTUAL TABLE highlights_fts USING fts5(
  quote, content='highlights', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE notes_fts USING fts5(
  body, content='notes', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
```

### 4.1 Format Export/Import Markdown Anotasi (v1)

````markdown
---
agam_annotations: 1
book_title: "Clean Architecture"
book_sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
exported_by: "Budi"
exported_at: "2026-12-22T10:00:00Z"
---

# Clean Architecture — Anotasi

## Halaman 12

> Arsitektur yang baik membuat sistem mudah dipahami dan dikembangkan.
<!-- agam:highlight {"page":12,"color":"yellow","rects":[[0.12,0.34,0.70,0.02]]} -->

**Note:** Bandingkan dengan bab 5.

## Halaman 15

<!-- agam:note {"page":15} -->
Catatan halaman tanpa highlight.

## Bookmarks

- Halaman 20 — Mulai bab 3 <!-- agam:bookmark {"page":20} -->
````

Aturan:
* Teks di luar komentar `agam:*` boleh diedit manusia; parser hanya memakai komentar + blok yang mengikutinya.
* Saat import: `book_sha256` wajib cocok; `page` harus ≤ `page_count`; `rects` harus dalam rentang 0–1; `color` harus salah satu dari 4 warna; versi format yang tidak dikenal ditolak.
* Bookmark ikut di-export & di-import (tetap privat).

---

## 5. Kebutuhan Non-Fungsional & Target Resource (Railway)

* **Target RAM:** ~20–60 MB saat *idle*; < 80 MB saat memproses upload PDF 200 MB (*streaming*).
* **Ukuran Docker Image:** < 50 MB (*multi-stage build* ke `alpine`, binary static `CGO_ENABLED=0`).
* **Performa:**
  * Pencarian katalog di 10.000 buku < 50 ms (p95).
  * Bundle awal SPA (tanpa reader) < 200 KB gzip; pdf.js di-*lazy-load*.
  * Memuat anotasi satu buku (≤ 1.000 item) < 100 ms.
* **Keamanan:** cookie `Secure`/`HttpOnly`/`SameSite=Lax`, cek `Origin` untuk request mutasi, *security headers* (CSP yang mengizinkan domain R2), sanitasi render Markdown note (tanpa HTML mentah), batas ukuran upload & import.
* **Rate limit:** login 5× gagal / 15 menit per IP; endpoint upload & import maks. **30 request/menit per user**.
* **Pembersihan:** objek upload yang tidak di-`complete` dihapus dari R2 setelah **24 jam** (job berkala di dalam proses Go).
* **Domain production:** **`book.agamtech.id`** (custom domain di Railway, HTTPS otomatis).
* **Repo & CI:** GitHub + GitHub Actions; Railway auto-deploy dari branch `main`.
* **Strategi Deployment (1 Service):**
  * **1 Persistent Volume kecil** di-mount ke `/data` (hanya `library.db` + WAL).
  * **`entrypoint.sh`:** `litestream restore -if-replica-exists` (jika volume kosong), lalu `litestream replicate -exec "/app/server"`.
* **Environment Variables Wajib:**
  * `PORT` (otomatis dari Railway)
  * `DB_PATH=/data/library.db`
  * `SESSION_SECRET`
  * `ADMIN_EMAIL` & `ADMIN_PASSWORD`
  * `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
  * `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT`
  * `GOOGLE_BOOKS_API_KEY` (opsional, untuk cadangan Fetch Info)
  * `MAX_UPLOAD_MB` (default `500`)
  * `SERVICE_WORKER` (default `on`; `off` mematikan mode offline dalam keadaan darurat)
  * `APP_BASE_URL=https://book.agamtech.id` (dipakai untuk cek `Origin`, dan CORS R2)

---

## 6. Roadmap Pengerjaan

1. **Fase 1 — Fondasi & Storage (Hari 1–3):** Setup monorepo (`cmd/`, `internal/`, `web/`), kontrak API (OpenAPI), migrasi SQLite + FTS5, storage R2 (presigned), Dockerfile + Litestream, fondasi SPA, PDF reader dasar.
2. **Fase 2 — Core Catalog, Reader & Anotasi (Hari 3–7):** Auth, upload PDF + cover di client, katalog + pencarian, sync progres, bookmark, highlight, notes, panel anotasi.
3. **Fase 3 — Berbagi & Polish (Hari 7–9):** Anotasi publik + moderasi, halaman "Semua Anotasi", export/import Markdown, shelves, Fetch Info, hardening, E2E, deploy Railway.

---

## 7. Log Keputusan

| # | Topik | Keputusan |
| :--- | :--- | :--- |
| D1 | Autentikasi | Session cookie opaque di tabel `sessions` (bukan JWT). |
| D2 | Hash password | argon2id. |
| D3 | Driver SQLite | `modernc.org/sqlite` (pure Go, tanpa CGO). |
| D4 | FTS5 | *External content table* disinkronkan di service layer. |
| D5 | Organisasi | Tags (`tags`, `book_tags`) dan Series (`series`, `series_index`) masuk MVP. |
| D6 | Upload | Presigned PUT langsung ke R2 + `complete` di server. |
| D7 | Download / baca | Redirect 302 ke presigned GET (TTL 15 menit). |
| D8 | Format | **PDF saja.** EPUB/CBZ/MOBI di luar scope. |
| D9 | Reader | pdf.js (foliate-js/epub.js tidak dipakai). |
| D10 | Cover & metadata | Cover dirender di client (pdf.js, halaman 1); metadata dari PDF Info/XMP + nama file + Fetch Info. |
| D11 | Highlight | Seleksi teks saja; rect dinormalisasi 0–1; 4 warna. |
| D12 | Notes | Melekat pada highlight **atau** berdiri sendiri per halaman. |
| D13 | Visibilitas anotasi | Privat default; highlight & note halaman bisa publik; publik terlihat semua user login; admin bisa menghapus anotasi publik. Bookmark selalu privat. |
| D14 | Fitur anotasi tambahan | Pilihan warna, export Markdown, import Markdown, halaman "Semua Anotasi" dengan pencarian. |
| D15 | Import anotasi | Dicocokkan via SHA-256 file; mode merge (duplikat dilewati); hasil import menjadi milik pengimpor & privat. |
| D16 | Fitur dipertahankan | Download PDF, Fetch Info (Open Library/Google Books, lihat D28), Tags & Series. |
| D17 | Upload duplikat | Dilewati otomatis + info & link ke buku yang sudah ada. |
| D18 | PDF berpassword | Ditolak saat upload jika butuh *user password*; *owner password* saja diterima. |
| D19 | Hapus buku | Dialog menampilkan dampak (jumlah anotasi/user/shelf), lalu cascade permanen. |
| D20 | Hapus user | Semua data user ikut terhapus, termasuk anotasi publik. |
| D21 | Import parsial | Item valid disimpan, item error dilewati & dilaporkan. |
| D22 | Display name | Bisa diubah user sendiri dan admin; default dari bagian depan email. |
| D23 | Session | 7 hari *sliding*. |
| D24 | Angka batas | `finished` ≥ 99%; note ≤ 10.000 karakter; import ≤ 5 MB (semula 1 MB, lihat D31); login lock 5×/15 menit; upload & import 30 req/menit/user; objek yatim dibersihkan setelah 24 jam. |
| D25 | Infrastruktur | GitHub + Actions; domain `book.agamtech.id`; library PDF Go: `pdfcpu` (pure Go). |
| D26 | Target pengguna | Teman/komunitas, 10–30 orang di tahun pertama; akun dibuat admin atau lewat link undangan (D38). |
| D27 | Password awal | Saran mengganti password setelah akun dibuat atau di-reset admin; bisa dilewati, tidak wajib. |
| D28 | Fetch Info | Google Books utama, Open Library cadangan (diubah pemilik 2026-12-24); batas waktu 5 detik total. API key Google Books disediakan pemilik lewat `GOOGLE_BOOKS_API_KEY`; bila kosong, hanya Open Library yang dipakai. |
| D29 | Unduh PDF | ~~Semua user yang login boleh mengunduh PDF asli.~~ Diganti D40. |
| D30 | Seleksi & warna highlight | Seleksi bawaan browser, dibulatkan ke kata utuh; menu di bawah layar; satu tombol Tandai dengan warna terakhir, warna bisa diganti sesudahnya. |
| D31 | Batas import | 5 MB per file (±13.000 highlight), diproses satu per satu. |
| D32 | Anotasi publik | Layer publik awalnya mati; pilihan user diingat. |
| D33 | Katalog | Tampilan awal grid sampul; pilihan user diingat. |
| D34 | PDF terlalu rumit | PDF dengan objek atau halaman melebihi batas ditolak permanen saat upload, dengan kode error dan pesan sendiri. |
| D35 | Salah kata sandi lama | Setelah 5 kali salah, ganti kata sandi terkunci 15 menit untuk akun itu; user tetap login. |
| D36 | Retensi backup | Backup database disimpan 7 hari. |
| D37 | OPDS | Dibatalkan 2026-12-24 (keputusan pemilik): membaca lewat browser dan mengunduh PDF sudah cukup. |
| D38 | Link undangan | Sekali pakai, berlaku 7 hari, selalu berperan `reader` (keputusan pemilik 2026-12-24). Hanya hash token yang disimpan. Undangan milik admin yang dihapus atau diturunkan perannya tidak berlaku lagi. |
| D39 | Peran kontributor | Upload tidak dibuka untuk semua `reader`; admin menunjuk `contributor`, yang hanya mengelola buku unggahannya sendiri (keputusan pemilik 2026-12-24). Buku lama dan buku milik user yang dihapus hanya dikelola admin. |
| D40 | Izin unduhan | Keputusan pemilik 2026-12-24: mengunduh PDF mati untuk semua buku, termasuk yang sudah ada, sampai admin mengizinkannya per buku. Hanya admin yang mengaturnya dan selalu boleh mengunduh; `contributor` mengikuti aturan `reader`, juga untuk buku unggahannya sendiri. Ini bukan proteksi salinan: web reader tetap membutuhkan berkasnya. |
| D41 | Rating & komentar | Permintaan pemilik 2026-12-24: semua user selain `admin` bisa memberi rating dan komentar, dan semua user yang login bisa membacanya. Rincian: satu ulasan per user per buku, rating 1–5 wajib, komentar opsional (teks polos, maks. 2.000 karakter), bisa diubah dan dihapus pemiliknya. `admin` tidak menulis ulasan, tetapi bisa menghapusnya (moderasi, seperti anotasi publik). |
| D42 | Filter katalog | Permintaan pemilik 2026-12-24: cari buku menurut bahasa, tag, penulis, dan penerbit. Letaknya kartu di kanan katalog, bukan sidebar: sidebar berisi navigasi semua halaman, bisa diciutkan, dan tidak ada di ponsel. Di layar yang lebih sempit isinya ada di lembar filter. Beberapa nilai dalam satu filter berarti ATAU; antarfilter DAN. Ditambah filter rating (permintaan pemilik di hari yang sama): pilih satu batas, misalnya "4 ke atas", dibandingkan dengan rata-rata ulasan; buku tanpa ulasan tidak ikut. |
| D43 | Aktivitas pengguna | Keputusan pemilik 2026-12-26: di Kelola → Pengguna, admin melihat buku bacaan, progres, rak, dan anotasi tiap user, **termasuk yang privat** (rak, highlight, catatan, bookmark). Hanya melihat, tidak mengubah. Tulisan "Hanya Anda" di aplikasi tidak diubah, karena saat ini penggunanya hanya pemilik; tinjau lagi sebelum mengundang orang lain. `contributor` dan `reader` tidak mendapat hak ini. |
| D44 | Mode offline (PWA) | Keputusan pemilik 2026-12-26: aplikasi dijadikan PWA. Semua user bisa memilih sendiri buku yang disimpan untuk offline; tidak ada penyimpanan otomatis. Buku tersimpan di dalam aplikasi, bukan sebagai berkas unduhan, sehingga tidak bergantung pada izin unduhan (D40). Keluar akun menghapus buku offline dari perangkat. Ini bukan proteksi salinan. |
| D45 | Buku offline mudah dikenali | Masukan pemilik 2026-12-27 setelah memakai versi pertama: ikon kecil di sampul tidak cukup untuk mengetahui buku mana yang sudah tersimpan. Pemilik meminta rak otomatis untuk buku offline. |
| D46 | Urutan nomor seri | Permintaan pemilik 2026-12-27: buku dalam satu seri tidak bisa diurutkan. Urutan baru `series` ditambahkan ke kontrak API (disetujui pemilik) dan aktif otomatis saat satu seri dibuka. Buku tanpa nomor berada di akhir. Membuka atau berganti seri selalu mulai dari nomor seri; urutan sebelumnya tidak terbawa, dan pilihan sesudahnya bertahan. |
| D47 | Penerbit, tahun, dan seri dari PDF | Permintaan pemilik 2026-12-27. Dibaca dari Info/XMP saat upload. Nilai yang meragukan dibiarkan kosong, bukan ditebak; tanggal pembuatan berkas bukan tahun terbit, kecuali tahun hak cipta di properti PDF menyebut tahun yang sama. Seri tidak ditebak dari judul. |
| D48 | Buku privat | Permintaan pemilik 2026-12-27: kontributor bisa mengunggah PDF yang hanya bisa dilihat pengunggahnya dan admin. Pilihannya per buku, bawaannya tetap "Semua pembaca", dan bisa diubah kapan saja oleh yang boleh mengedit buku itu. Bagi orang lain bukunya seolah tidak ada, termasuk di pencarian, jumlah di filter, rak, anotasi, ulasan, sampul, dan tautan langsung. Bila pengunggahnya dihapus, hanya admin yang melihatnya. Menjadikan buku privat tidak menghapus progres atau anotasi orang lain, hanya menyembunyikannya. Privat berarti disembunyikan dari anggota lain selain admin, bukan dirahasiakan dari layanan luar: info buku otomatis (Google Books, Open Library, Crossref) tetap berjalan (pemilik, 2026-12-27). Sejak 2026-12-28 pilihannya bertulisan "Hanya saya saja" (permintaan pemilik); admin tetap bisa melihatnya. |
| D49 | Info PDF untuk buku lama | Disetujui pemilik 2026-12-27. Buku yang diunggah sebelum D47 dibaca ulang satu kali, otomatis setelah deploy. Hanya penerbit, tahun, nama seri, dan nomor seri yang kosong diisi; nilai yang sudah ada tidak diubah. Bahasa tidak diubah, karena nilai bawaan tidak bisa dibedakan dari pilihan pengguna. |
| D50 | Filter seri | Permintaan pemilik 2026-12-27: filter seri di Katalog, supaya mudah membaca seri tertentu. |
| D51 | Halaman Beranda | Permintaan pemilik 2026-12-27: halaman home/dashboard untuk pengguna, karena Katalog sudah mulai kompleks. Isi yang disetujui: Lanjutkan membaca, Lanjutkan seri, Seri buku, Baru ditambahkan; Katalog khusus mencari dan menelusuri. Menu bawah ponsel: Beranda, Katalog, Rak, Anotasi, Unggah; Profil lewat foto akun di kanan atas. Ditegaskan pemilik 2026-12-28: menu bawah ponsel paling banyak 5, tanpa Profil. |
| D52 | Pencapaian membaca | Permintaan pemilik 2026-12-27: sesuatu di Beranda yang membuat pengguna ketagihan terus membaca, seperti pencapaian di game. Yang disetujui: runtutan hari, target harian, lencana, dan perayaan singkat. Bolos satu hari dalam seminggu tidak memutus runtutan, melompat halaman tidak dihitung, bacaan offline ikut dihitung, tanpa papan peringkat. Satu halaman sehari cukup untuk runtutan; target awal 20 halaman dan bisa diubah. Tampilannya disetujui; kontrak API dan aturan hitungnya ada di D55. Angka tidak berkurang bila buku dihapus atau menjadi privat. |
| D53 | Kiriman anotasi tepat sekali | Disetujui pemilik 2026-12-27: header opsional `Idempotency-Key` saat membuat highlight, catatan, dan bookmark; `200` bila kiriman itu sudah tersimpan, `410` bila anotasinya sudah dihapus. Kuncinya disimpan tanpa batas waktu dalam satu tabel baru. |
| D54 | API Beranda | Disetujui pemilik 2026-12-27: alamat baru `GET /api/series/continue` (seri yang minimal satu bukunya sudah selesai, dengan buku berikutnya dan jumlah selesai; urut dari seri yang terakhir diselesaikan bukunya (waktu selesai tidak tersimpan, jadi yang dipakai waktu terakhir buku selesai itu dibuka); seri yang bukunya sedang dibaca atau sudah tamat tidak ikut), serta tambahan jumlah selesai dan tiga buku pertama di `GET /api/series`. |
| D55 | API dan aturan pencapaian | Disetujui pemilik 2026-12-27, rinciannya di [rancangan-pencapaian.md](rancangan-pencapaian.md): tiga alamat API, tiga tabel, dan dua kolom di `users`. Buku yang sudah selesai sebelum fitur ini ikut dihitung untuk lencana "Buku pertama" dan "Satu seri tamat". Buku yang hanya ditandai selesai, tanpa dibaca di aplikasi, tidak memberi lencana. |
| D56 | Nama pengunggah | Permintaan pemilik 2026-12-28: halaman detail buku menampilkan nama tampilan pengunggahnya kepada semua yang boleh melihat buku itu, bukan hanya tanda untuk pengunggahnya sendiri. Tampilan dan field API baru `BookDetail.uploader` (nama tampilan dan `is_you`) disetujui pemilik 2026-12-28. |
| D57 | Rak "Buku Saya" | Permintaan pemilik 2026-12-28: kontributor otomatis punya rak "Buku Saya" berisi buku unggahannya, untuk memudahkan mengelolanya. Raknya otomatis dan tidak bisa diubah, dihapus, atau dijadikan publik. Tampilan dan parameter API baru `uploaded_by_me` di `GET /api/books` disetujui pemilik 2026-12-28. |
| D58 | Tampilan memuat saat dibuka | Permintaan pemilik 2026-12-29: aplikasi yang dibuka dari layar utama menampilkan kemajuan memuat, bukan layar kosong. |
| D59 | Aplikasi langsung tampil saat dibuka | Permintaan pemilik 2026-12-29: lambang dan tanda memuat langsung tampil, walaupun memuatnya lama. Karena itu aplikasi yang sudah lengkap di perangkat dibuka dari salinannya, dan server diperiksa sesudahnya. Akibatnya sesudah deploy yang tampil lebih dulu versi lama; versi baru diunduh di latar belakang dan dipakai dengan sendirinya: langsung bila halamannya belum disentuh, selain itu saat berpindah halaman. Tidak pernah saat membaca buku atau ada tulisan yang belum disimpan. "Muat ulang" tetap mengambil versi server. |
