# Implementation Plan — Agam Bookshelf

> **Sumber:** [`docs/prd.md`](./prd.md) v2.1 (PDF-only + bookmark, highlight & notes)
> **Diperbarui:** 2026-12-22
> Rencana ini disusun supaya **bisa dikerjakan paralel** oleh beberapa developer/agent. Semua keputusan sudah dikunci di PRD §7 (D1–D25).
> **Eksekutor:** 5 agent AI paralel (1 agent per track), masing-masing di git worktree sendiri. Proses kerja agent ada di **Bagian 2**.

---

## 1. Strategi Paralelisasi

### 1.1 Prinsip
1. **Contract-first.** `AB-002` (OpenAPI spec + format export Markdown PRD §4.1) di-merge di hari pertama. Frontend memakai **mock MSW** yang digenerate dari spec, jadi tidak perlu menunggu backend.
2. **Auth stub untuk memutus dependensi.** `AB-004` menyediakan interface `auth.CurrentUser(ctx)` beserta middleware stub untuk dev/test (user dibaca dari header `X-Dev-User`). Semua API fitur (buku, katalog, progres, anotasi, shelves) bisa dibangun **tanpa menunggu** autentikasi asli (`AB-013`). Stub dimatikan di build produksi.
3. **Package murni sejak hari pertama.** Ekstraktor metadata PDF, client Fetch Info, codec Markdown anotasi, dan storage tidak bergantung pada DB atau HTTP, sehingga bisa dikerjakan di Wave 1.
4. **Reader terisolasi.** PDF reader dan engine highlight dikembangkan dengan PDF sampel lokal dan state lokal. Integrasi ke API dilakukan belakangan.
5. **Kepemilikan folder jelas** untuk mengurangi konflik merge:

| Track | Folder |
| :--- | :--- |
| BE-1 | `internal/db`, `internal/config`, `internal/auth`, `internal/user`, `internal/progress`, `internal/annotation` |
| BE-2 | `internal/storage`, `internal/pdfmeta`, `internal/enrich`, `internal/book`, `internal/catalog`, `internal/opds` |
| OPS | `Dockerfile`, `entrypoint.sh`, `litestream.yml`, `.github/`, `deploy/`, `e2e/`, `internal/annotation/mdcodec`, `internal/shelf` |
| FE-1 | `web/src/app`, `web/src/components`, `web/src/features/{auth,catalog,book,admin,shelves,annotations-page}` |
| FE-2 | `web/src/features/reader`, `web/src/features/annotations` |

File bersama juga punya pemilik: **BE-1** → `cmd/server`, `internal/server` (kecuali satu baris registrasi di `routes.go`), `internal/httpx`, `internal/app`; **OPS** → `Makefile`, `go.mod`/`go.sum`, `.github/`, `.golangci.yml`; **FE-1** → `web/src/main.tsx`, `web/package.json`. Penambahan dependensi di `go.mod`/`go.sum` dan `web/package.json` boleh dilakukan track mana pun; konflik diselesaikan dengan rebase ke `main` lalu `go mod tidy` / `pnpm install`.

### 1.2 Track & Peran

| Track | Peran | Fokus |
| :--- | :--- | :--- |
| **BE-1** | Backend Platform & Anotasi | DB, config, auth, user, progres, API anotasi |
| **BE-2** | Backend Buku | Storage R2, metadata PDF, upload, katalog/FTS, download, Fetch Info, OPDS |
| **FE-1** | Frontend App | Fondasi SPA, login, katalog, detail, admin, shelves, halaman "Semua Anotasi" |
| **FE-2** | Frontend Reader | PDF reader, sync progres, highlight engine, UI anotasi |
| **OPS** | DevOps / QA (+ backend ringan) | Docker, Litestream, codec Markdown, API shelves, E2E, Railway |

> Setiap track dijalankan oleh **1 agent AI**. Agent mengambil tiket di track-nya sesuai urutan wave dan hanya memulai tiket jika semua dependensinya sudah `Done` (merged ke `main`).

### 1.3 Wave

| Wave | Estimasi | Tiket yang bisa jalan **bersamaan** |
| :--- | :--- | :--- |
| **Wave 0 — Kontrak** | Hari 1 | AB-001, AB-002 |
| **Wave 1 — Fondasi** | Hari 1–3 | AB-003, AB-004, AB-005, AB-006, AB-007, AB-008, AB-009, AB-010, AB-011, AB-041, AB-042 |
| **Wave 2 — Fitur Inti** | Hari 3–7 | AB-012 s/d AB-035 |
| **Wave 3 — Integrasi & Polish** | Hari 7–9 | AB-036, AB-037, AB-038, AB-039 |
| **Wave 4 — Release** | Hari 9 | AB-040 |

**Target: ±9 hari kerja dengan 5 agent.** *Critical path* ada di FE-2: AB-011 → AB-041 → AB-032 → AB-033 → AB-034 → AB-038.
Setiap akhir wave ada **wave gate** (review manusia), lihat §2.4.

### 1.4 Dependency Graph

```mermaid
flowchart LR
  subgraph W0[Wave 0]
    A001[AB-001 Scaffold]
    A002[AB-002 API Contract]
  end
  subgraph W1[Wave 1]
    A003[AB-003 DB & FTS]
    A004[AB-004 Config + Auth Stub]
    A005[AB-005 Storage R2]
    A006[AB-006 PDF Metadata]
    A007[AB-007 Fetch Info Client]
    A008[AB-008 Dockerfile]
    A009[AB-009 MD Codec]
    A010[AB-010 FE Foundation]
    A011[AB-011 PDF Reader Core]
    A041[AB-041 Spike Seleksi Mobile]
  end
  subgraph W2B[Wave 2 Backend]
    A012[AB-012 Litestream]
    A013[AB-013 Auth]
    A014[AB-014 User API]
    A015[AB-015 Book CRUD API]
    A016[AB-016 Upload API]
    A017[AB-017 Catalog FTS API]
    A018[AB-018 Download/Cover]
    A019[AB-019 Progress API]
    A020[AB-020 Shelves API]
    A021[AB-021 Annotation API]
    A022[AB-022 Public & Moderation]
    A023[AB-023 Search/Export/Import API]
  end
  subgraph W2F[Wave 2 Frontend]
    A024[AB-024 Login UI]
    A025[AB-025 Catalog UI]
    A026[AB-026 Detail UI]
    A027[AB-027 Upload UI]
    A028[AB-028 Edit Metadata UI]
    A029[AB-029 User Mgmt UI]
    A030[AB-030 Shelves UI]
    A031[AB-031 Progress Sync]
    A032[AB-032 Highlight Engine]
    A033[AB-033 Annotation UI]
    A034[AB-034 Public Layer UI]
    A035[AB-035 All Annotations Page]
  end
  subgraph W3[Wave 3]
    A036[AB-036 OPDS, dibatalkan]
    A037[AB-037 Hardening]
    A038[AB-038 Integrasi & E2E]
    A039[AB-039 Deploy Railway]
  end
  A040[AB-040 UAT & Release]

  A001 --> A003 & A004 & A005 & A006 & A007 & A008 & A009 & A011
  A001 & A002 --> A010
  A008 --> A012
  A003 & A007 & A009 --> A043
  A043 --> A013 & A015 & A016 & A023 & A024 & A028
  A003 & A004 --> A013 & A017 & A019 & A020 & A021
  A013 --> A014
  A003 & A004 & A005 & A007 --> A015
  A005 & A006 & A015 --> A016
  A005 & A015 --> A018
  A021 --> A022
  A009 & A021 --> A023
  A010 --> A024 & A025 & A026 & A027 & A028 & A029 & A030 & A035
  A011 --> A031 & A041
  A041 --> A032
  A032 --> A033 --> A034
  A013 & A017 & A018 --> A036
  A013 & A016 & A023 --> A037
  W2B & W2F --> A038
  A012 & A038 --> A039
  A037 & A039 --> A040
```

---

## 2. Ketentuan Umum & Proses Kerja Agent

### 2.1 Alur kerja per tiket
1. Agent memastikan semua tiket di **Depends on** berstatus `Done`, lalu mengubah status tiket menjadi `In Progress`.
2. Kerjakan di worktree track masing-masing, di branch `ab-XXX-<slug-singkat>` yang dibuat dari `main` terbaru.
3. Buka PR berjudul `AB-XXX: <judul tiket>`. Deskripsi PR berisi checklist DoD tiket + DoD global, dengan bukti untuk tiap poin (output test, angka benchmark, screenshot).
4. **Agent reviewer** terpisah menjalankan `/code-review` pada PR. Temuan dengan severity *important* wajib diperbaiki sebelum merge.
5. **Auto-merge (squash)** begitu CI hijau dan review agent lolos. Status tiket → `Done`.
6. Jika terhambat lebih dari 2 jam (dependensi bermasalah, kontrak perlu diubah, DoD tidak bisa dipenuhi), set status `Blocked` dan tulis alasannya di PR/issue untuk ditinjau manusia.

### 2.2 Aturan anti-konflik untuk agent paralel
- **Migrasi DB:** nomor file per track supaya tidak bentrok: BE-1 `0001–0099`, BE-2 `0100–0199`, OPS `0200–0299`. Skema awal PRD §4 seluruhnya ada di AB-003.
- **Routing backend:** AB-001 membuat `internal/server/routes.go` yang memanggil `Register(r chi.Router, d *app.Deps)` dari setiap package fitur. Agent hanya menambah satu baris di file ini; logika routing ada di package masing-masing. Dependensi bersama (DB, storage, auth, config) dioper lewat `internal/app.Deps` (tiket yang membuat dependensi menambah field-nya), dan respons JSON/error memakai `internal/httpx` (`WriteJSON`, `WriteError`).
- **OpenAPI:** spec dipecah per domain (`api/paths/{auth,books,uploads,progress,shelves,annotations,users}.yaml`) lalu digabung dengan `redocly bundle`. Agent hanya mengubah file domain miliknya. Perubahan kontrak lintas track wajib diberi label `contract-change`; auto-merge dinonaktifkan untuk PR berlabel ini dan perlu persetujuan manusia.
- **Routing frontend:** setiap fitur mengekspor `routes.tsx`; file router utama hanya mengimpor.
- **Shared component** (`web/src/components`) dimiliki FE-1. FE-2 yang butuh komponen baru membuatnya di foldernya sendiri dulu, lalu FE-1 mempromosikannya ke shared jika perlu.
- **Tidak boleh** mengubah file milik track lain kecuali satu baris registrasi di atas.

### 2.3 Pengaman auto-merge
- Branch protection di `main`: required checks = `ci-go`, `ci-web`, `ci-docker`, `e2e` (setelah AB-038), plus status `agent-review`.
- Auto-merge dinonaktifkan untuk PR berlabel `contract-change`, `migration-destructive`, atau `security`.
- Tidak boleh force-push ke `main`; revert lewat PR.

### 2.4 Wave gate (review manusia)
Di akhir setiap wave, manusia memeriksa dulu sebelum wave berikutnya dibuka:
- **Gate 0:** kontrak API & struktur repo (AB-001, AB-002) — wajib disetujui sebelum Wave 1 dimulai.
- **Gate 1:** demo reader + spike mobile (AB-011, AB-041); hasil spike menentukan pendekatan AB-032.
- **Gate 2:** demo alur end-to-end dengan mock + API asli.
- **Gate 3:** staging di Railway sebelum rilis.

### 2.5 Legenda & DoD global

**Legenda status:** `To Do` · `In Progress` · `In Review` · `Done` · `Blocked` · `Cancelled`
**Estimasi:** S = ≤ 0,5 hari · M = 1 hari · L = 2 hari

### Definition of Done Global (berlaku untuk semua tiket)
- Kode di-merge ke `main` lewat PR yang sudah di-review.
- CI hijau: `go vet`, `golangci-lint`, `go test ./...`, `pnpm lint`, `pnpm typecheck`, `pnpm test`.
- Logika baru punya unit test (coverage package backend ≥ 70%).
- Endpoint sesuai `api/openapi.yaml`; spec diperbarui di PR yang sama jika berubah.
- Env var baru didokumentasikan di `.env.example`; tidak ada secret yang ter-commit.
- Komponen UI responsif di 360px, 768px, dan 1280px.
- Setiap poin DoD **dapat diverifikasi dengan perintah** (test, script, atau Playwright) dan buktinya dicantumkan di PR.

---

## 3. Daftar Tiket

### Wave 0 — Kontrak

#### AB-001 · Scaffold monorepo
| Field | Isi |
| :--- | :--- |
| **Track** | OPS · **Estimasi** S · **Depends on** — · **Status** `Done` |
| **Deskripsi** | Struktur `cmd/server`, `internal/`, `api/`, `web/` (Vite + React + TS + Tailwind), `go.mod` dengan Chi, `Makefile` (`dev`, `build`, `test`, `lint`, `gen`), `.env.example`, pipeline CI GitHub Actions, folder `testdata/pdf/` berisi PDF sampel (teks, hasil scan, ber-outline, 300+ halaman, ber-*user password*, ber-*owner password*), `internal/server/routes.go` dan struktur OpenAPI per domain (§2.2), repo GitHub dengan branch protection, auto-merge, label PR, dan workflow `agent-review`. |
| **DoD** | • `make dev` menjalankan Go + Vite dev server (proxy `/api`).<br>• `make build` menghasilkan 1 binary dengan SPA ter-embed via `go:embed`.<br>• CI berjalan di setiap PR.<br>• README berisi cara menjalankan aplikasi secara lokal.<br>• Branch protection & auto-merge aktif sesuai §2.3 (diuji dengan PR dummy).<br>• `CONTRIBUTING.md` memuat aturan §2.1–2.2 untuk agent. |

#### AB-002 · Kontrak API (OpenAPI) + mock
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 + FE-1 (pairing) · **Estimasi** M · **Depends on** — · **Status** `Done` |
| **Deskripsi** | Tulis `api/openapi.yaml` untuk seluruh endpoint MVP: auth, users, books (list/search/detail/CRUD/enrich), uploads (init/complete), file & cover, progress, shelves, bookmarks, highlights, notes, anotasi publik, pencarian anotasi, export/import. Tetapkan format error, pagination berbasis cursor, dan konvensi naming. Generate tipe TS dan handler MSW dengan data contoh. |
| **DoD** | • Spec lolos `redocly lint`.<br>• `pnpm gen:api` menghasilkan `web/src/api/schema.ts`.<br>• Setiap endpoint punya handler MSW.<br>• Contoh file export Markdown (PRD §4.1) tersedia di `testdata/annotations/`. |

---

### Wave 1 — Fondasi

#### AB-003 · Layer database, migrasi & FTS5
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** M · **Depends on** AB-001 · **Status** `Done` |
| **Deskripsi** | `modernc.org/sqlite` dengan PRAGMA sesuai PRD §4, runner migrasi embedded, seluruh skema PRD §4 (termasuk `sessions`, `tags`, `bookmarks`, `highlights`, `notes`, dan 3 tabel FTS *external content*). Helper transaksi + helper sinkronisasi FTS (`insert`/`delete`/`update`) + fixture DB in-memory untuk test. Satu koneksi writer + pool reader. |
| **DoD** | • Migrasi otomatis saat startup dan idempoten.<br>• Test cascade delete (hapus buku → anotasi, progres, shelf entry ikut terhapus).<br>• Test helper FTS: insert/update/delete tetap konsisten dengan tabel sumber.<br>• Tidak ada `database is locked` pada test tulis paralel. |

#### AB-004 · Config, logging, health & auth stub
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** S · **Depends on** AB-001 · **Status** `Done` |
| **Deskripsi** | Loader env var (PRD §5) dengan validasi *fail-fast*, `slog` JSON, middleware request-id/recover/log, `GET /healthz`, graceful shutdown. Definisikan interface `auth.CurrentUser(ctx)` dan `RequireRole`, beserta **middleware stub** (`X-Dev-User: <id>:<role>`) yang hanya aktif dengan build tag `dev`. |
| **DoD** | • Server menolak start jika env wajib kosong.<br>• `/healthz` mengembalikan status DB.<br>• SIGTERM menutup DB dengan bersih.<br>• Build produksi terbukti tidak mengandung stub (test build tag). |

#### AB-005 · Storage client (R2 + local FS)
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** M · **Depends on** AB-001 · **Status** `Done` |
| **Deskripsi** | Interface `Storage`: `PresignPut`, `PresignGet`, `Open` (stream + range), `Put`, `Delete`, `Stat`. Implementasi R2 (AWS SDK v2) dan `LocalFS` untuk dev/test. Konvensi key `books/{uuid}.pdf`, `covers/{uuid}.jpg`. Siapkan `deploy/r2-cors.json`. |
| **DoD** | • Kedua implementasi lolos test suite kontrak yang sama.<br>• Integration test presign PUT/GET di MinIO (CI).<br>• Streaming terbukti tidak me-load seluruh file ke RAM (file ≥ 100 MB). |

#### AB-006 · Ekstraktor metadata PDF
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** M · **Depends on** AB-001 · **Status** `Done` |
| **Deskripsi** | Package murni `internal/pdfmeta` (pure Go, **`pdfcpu`**): dari `io.ReadSeeker`, ambil judul, penulis, subjek, kata kunci (Info dictionary/XMP) dan jumlah halaman. Deteksi enkripsi: kembalikan `ErrPasswordRequired` jika PDF butuh *user password*; PDF dengan *owner password* saja tetap diproses. Hitung SHA-256 secara streaming. Fallback judul dari nama file yang dibersihkan. |
| **DoD** | • Test dengan seluruh PDF di `testdata/pdf/`, termasuk PDF tanpa metadata.<br>• PDF ber-*user password* → `ErrPasswordRequired`; ber-*owner password* → sukses.<br>• File rusak mengembalikan error tanpa panic (fuzz test dasar).<br>• Pemakaian RAM terbatas pada PDF besar. |

#### AB-007 · Client Fetch Info
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** S · **Depends on** AB-001 · **Status** `Done` |
| **Deskripsi** | Package `internal/enrich`: cari via ISBN atau judul+penulis ke Open Library (utama) dan Google Books (fallback). Hasil dinormalisasi menjadi daftar kandidat metadata. |
| **DoD** | • Timeout 5 detik, User-Agent generik.<br>• Unit test memakai HTTP mock.<br>• Mengembalikan kandidat tanpa menulis ke DB. |

#### AB-008 · Dockerfile multi-stage + entrypoint
| Field | Isi |
| :--- | :--- |
| **Track** | OPS · **Estimasi** M · **Depends on** AB-001 · **Status** `Done` |
| **Deskripsi** | Stage `node` (build SPA) → stage `golang` (`CGO_ENABLED=0`, `-ldflags="-s -w"`) → stage `alpine` + binary + `litestream`. `entrypoint.sh` sesuai PRD §5. |
| **DoD** | • Image final **< 50 MB**, dihitung dari ukuran terkompresi (yang diunduh dari registry).<br>• Container berjalan sebagai non-root dengan volume `/data`.<br>• Build image dijalankan di CI. |

#### AB-009 · Codec Markdown anotasi
| Field | Isi |
| :--- | :--- |
| **Track** | OPS · **Estimasi** M · **Depends on** AB-001 · **Status** `Done` |
| **Deskripsi** | Package murni `internal/annotation/mdcodec` sesuai PRD §4.1. `Encode(book, bookmarks, highlights, notes) → []byte` dan `Decode([]byte) → (header, items, errors)`. Validasi versi format, `book_sha256`, rentang `page`, `rects` 0–1, enum `color`. Parser toleran terhadap teks yang diedit manusia di luar komentar `agam:*`. |
| **DoD** | • Round-trip test: `Decode(Encode(x)) == x`.<br>• File di `testdata/annotations/` ter-parse dengan benar.<br>• Input berbahaya (HTML/script, JSON rusak, file > 1 MB) ditolak dengan pesan error per baris.<br>• Fuzz test tanpa panic. |

#### AB-010 · Fondasi frontend
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** M · **Depends on** AB-001, AB-002 · **Status** `Done` |
| **Deskripsi** | React Router, layout responsif (sidebar desktop / bottom-nav mobile), API client bertipe + TanStack Query, MSW di mode dev (`VITE_USE_MOCK=1`), komponen dasar (Button, Input, Modal, Toast, Skeleton, ConfirmDialog), dark mode global, code-splitting per route. |
| **DoD** | • Bundle awal (tanpa reader) **< 200 KB gzip**.<br>• Semua halaman bisa dikembangkan dengan mock tanpa backend.<br>• Interceptor 401 → redirect ke login. |

#### AB-011 · PDF reader core (pdf.js)
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** L · **Depends on** AB-001 · **Status** `Done` |
| **Deskripsi** | Komponen `<PdfReader src initialPage onPageChange>` di `web/src/features/reader`: render lazy per halaman (virtualized), **text layer aktif**, navigasi tombol/keyboard/swipe, lompat ke halaman, outline PDF, zoom, fit-to-width, fit-to-page, tema Light/Sepia/Dark, preferensi di `localStorage`. Sediakan *slot overlay* per halaman untuk layer anotasi. |
| **DoD** | • PDF 300+ halaman tetap lancar (hanya halaman di sekitar viewport yang dirender).<br>• Text layer bisa diseleksi di semua level zoom.<br>• Bekerja dengan HTTP Range (presigned GET).<br>• pdf.js + worker di-lazy-load. |

#### AB-041 · Spike seleksi teks mobile
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** S · **Depends on** AB-011 · **Status** `Done` |
| **Deskripsi** | Prototipe *throwaway* di `web/src/features/annotations/spike`: seleksi teks pada text layer pdf.js lalu diubah menjadi rect ternormalisasi di **iOS Safari** dan **Android Chrome** (perangkat asli atau BrowserStack/emulator). Jika seleksi native tidak presisi, uji fallback mode **"tap kata awal → tap kata akhir"**. Hasilnya berupa rekomendasi pendekatan untuk AB-032. |
| **DoD** | • Laporan singkat `docs/spikes/mobile-selection.md` berisi hasil per browser, rekaman/screenshot, dan pendekatan yang dipilih.<br>• Pendekatan disetujui di Gate 1.<br>• Kode spike tidak di-merge ke jalur produksi (hanya laporan). |

#### AB-042 · Design system shadcn/ui
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** M · **Depends on** AB-010, AB-011 · **Status** `Done` |
| **Deskripsi** | Ditambahkan atas permintaan pemilik sebelum Gate 1. Ganti komponen dasar buatan sendiri dengan **shadcn/ui**, tambah komponen yang dibutuhkan UI Wave 2 (Card, DropdownMenu, Tabs, Sheet, dll.), dan tetapkan token warna, tipografi, jarak, serta tema gelap. Sidebar desktop memakai komponen Sidebar shadcn dengan **`variant="inset"`** (permintaan pemilik); mobile tetap bottom-nav. Terapkan ke AppShell, halaman status, dan toolbar reader. Desain mengacu pada pola Adobe Acrobat, PDF Expert, Apple Books, Kindle, dan Readwise (permintaan pemilik): di ponsel halaman tampil penuh, kontrol mengambang dan bisa disembunyikan, zoom dengan cubit dan ketuk dua kali, scrubber halaman, pengaturan di bottom sheet. Buat pratinjau desain (dev only, data contoh) untuk Katalog, Detail Buku, dan Reader. Isi halaman Wave 2 tetap dikerjakan tiketnya masing-masing. |
| **DoD** | • Tidak ada lagi komponen dasar ganda; semua pemakai lama sudah pindah.<br>• Setiap kontrol reader berfungsi; tidak ada tombol pajangan. Interaksi baru punya test.<br>• Pratinjau interaktif dicoba pemilik di iPhone.<br>• Pratinjau Katalog, Detail Buku, dan Reader di 360, 768, dan 1280 px, terang dan gelap, **disetujui pemilik**.<br>• Kontras teks WCAG AA, bisa dipakai penuh dengan keyboard, target sentuh ≥ 44 px di mobile.<br>• Bundle awal tetap < 200 KB gzip; pratinjau tidak ikut build produksi.<br>• `web/README.md` memuat cara memakai dan menambah komponen. |

---

### Cara kerja Wave 2 (hasil wawancara 2026-12-23)

- **Urutan:** AB-043 selesai lebih dulu, lalu kelima track berjalan paralel.
- **Tampilan diperiksa pemilik per kelompok** lewat link pratinjau di iPhone. Tiket UI baru di-merge setelah kelompoknya disetujui:
  - **Kelompok 1, katalog dan akun:** AB-024, AB-025, AB-026, AB-029, AB-030. Disetujui pemilik 2026-12-23.
  - **Kelompok 2, kelola buku (admin):** AB-027, AB-028. Disetujui pemilik 2026-12-23.
  - **Kelompok 3, reader dan anotasi:** AB-031, AB-032, AB-033, AB-034, AB-035. Disetujui pemilik 2026-12-23.
- **Review:** hasil agent reviewer dicatat di deskripsi PR, menggantikan status `agent-review`.
- **AB-032** baru `Done` setelah daftar uji di iPhone dan Android milik pemilik lolos.

### Wave 2 — Fondasi

#### AB-043 · Penyesuaian kontrak & fondasi Wave 2
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** S · **Depends on** AB-003, AB-007, AB-009 · **Status** `Done` |
| **Deskripsi** | Menerapkan keputusan D27, D28, D31, dan D34 sebelum track lain mulai (`contract-change`, disetujui pemilik lewat wawancara). **Kontrak:** penanda saran ganti password pada data user sendiri, batas Fetch Info 5 detik total, kode error untuk Fetch Info tanpa judul/ISBN dan untuk PDF terlalu rumit, batas import 5 MB. **Kode:** migrasi kolom penanda password di `users`, API key Google Books opsional lewat `GOOGLE_BOOKS_API_KEY` di `internal/enrich`, naikkan `mdcodec.MaxBytes`. **CI:** `ci-docker` menjadi check wajib; langkah test memori PDF tanpa `-race`. |
| **DoD** | • `make api-check` lulus; tipe dan mock frontend dibuat ulang.<br>• Tanpa API key, Google Books dilewati; key tidak pernah muncul di log, URL, atau pesan error (test).<br>• Migrasi berjalan pada database yang sudah berisi data (test).<br>• `Decode` file 5 MB terburuk: puncak memori diukur dan dijaga test.<br>• `ci-docker` dijadikan check wajib (oleh pemilik di pengaturan GitHub). |

---

### Wave 2 — Fitur Inti (Backend)

#### AB-012 · Litestream & uji restore
| Field | Isi |
| :--- | :--- |
| **Track** | OPS · **Estimasi** S · **Depends on** AB-008 · **Status** `Done` |
| **Deskripsi** | `litestream.yml` (replika ke R2 dengan prefix `db/`, retention, sync interval). Script uji: volume kosong → restore otomatis. |
| **DoD** | • Data tetap utuh setelah container dan volume dibuat ulang.<br>• Prosedur restore manual tertulis di `docs/runbook.md`. |

#### AB-013 · Autentikasi backend
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** L · **Depends on** AB-003, AB-004 · **Status** `Done` |
| **Deskripsi** | Implementasi asli interface dari AB-004: argon2id, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `PATCH /api/auth/me/password`, session opaque di tabel `sessions` (**7 hari sliding**), bootstrap admin, rate limit login per IP (**5× gagal → kunci 15 menit**), helper Basic Auth untuk OPDS, job pembersihan session kedaluwarsa. |
| **DoD** | • Cookie `HttpOnly`, `Secure` (prod), `SameSite=Lax`.<br>• Bootstrap admin hanya terjadi sekali; password tidak pernah masuk log.<br>• 5× login gagal → 429 selama 15 menit (test dengan jam palsu).<br>• Session tidak aktif > 7 hari ditolak; session aktif diperpanjang.<br>• Ganti password me-revoke semua session lain. |

#### AB-014 · API manajemen user
| Field | Isi |
| :--- | :--- |
| **Track** | OPS (dipindah dari BE-1) · **Estimasi** S · **Depends on** AB-013 · **Status** `Done` |
| **Deskripsi** | `GET/POST/PATCH/DELETE /api/users` (admin): buat user, ubah role & display name, reset password, hapus user. `PATCH /api/auth/me` agar user bisa mengubah display name sendiri. Display name default = bagian depan email. Hapus user = cascade semua data, termasuk anotasi publik. |
| **DoD** | • Admin terakhir tidak bisa dihapus atau diturunkan rolenya.<br>• Reset password me-revoke session user tersebut.<br>• Hapus user menghapus progres, shelf, bookmark, highlight, dan notes (termasuk yang publik) — dibuktikan dengan test.<br>• Display name divalidasi (1–50 karakter, di-trim).<br>• Test otorisasi untuk setiap endpoint. |

#### AB-015 · API CRUD buku & metadata
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** M · **Depends on** AB-003, AB-004, AB-005, AB-007 · **Status** `Done` |
| **Deskripsi** | `GET /api/books/{id}` (detail + progres user), `PATCH /api/books/{id}` (metadata, penulis, tag, seri), `PUT /api/books/{id}/cover`, `GET /api/books/{id}/delete-impact` (jumlah anotasi, user terdampak, shelf), `DELETE /api/books/{id}` (cascade record + objek R2), `GET /api/books/{id}/enrich`. Sinkronisasi `authors_text`, `tags_text`, dan `books_fts` dalam satu transaksi. Endpoint tulis hanya untuk admin. |
| **DoD** | • Upsert penulis/tag dan relasi lama dibersihkan.<br>• FTS selalu konsisten (test).<br>• Delete menghapus PDF + cover di storage serta seluruh anotasi semua user.<br>• `delete-impact` mengembalikan angka yang akurat (test dengan data seed).<br>• Reader mendapat 403 di endpoint tulis. |

#### AB-016 · API upload PDF (presigned)
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** L · **Depends on** AB-005, AB-006, AB-015 · **Status** `Done` |
| **Deskripsi** | `POST /api/uploads` (validasi nama, ukuran ≤ `MAX_UPLOAD_MB`) → presigned PUT. Client mengunggah PDF + cover JPEG. `POST /api/uploads/{id}/complete` → server stream dari R2: cek magic bytes `%PDF-`, tolak PDF ber-*user password* (422 `password_protected`), hitung SHA-256; jika duplikat → respons `status: "skipped_duplicate"` + `existing_book_id` dan objek R2 dihapus; selain itu ekstrak metadata (AB-006) dan buat record buku + FTS. Bersihkan objek yatim jika gagal atau tidak di-complete dalam 24 jam. |
| **DoD** | • Upload end-to-end berhasil di MinIO.<br>• RAM server < 80 MB saat memproses PDF 200 MB.<br>• File non-PDF dan PDF ber-*user password* ditolak dengan pesan jelas.<br>• Duplikat mengembalikan `skipped_duplicate` + id buku yang sudah ada, tanpa membuat record baru.<br>• Rate limit 30 request/menit per user.<br>• Job pembersihan objek yatim berjalan dan dites. |

#### AB-017 · API katalog & pencarian FTS5
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** M · **Depends on** AB-003, AB-004 · **Status** `Done` |
| **Deskripsi** | `GET /api/books?q=&sort=newest\|title\|last_read&author=&tag=&series=&cursor=&limit=`, prefix match + `bm25`, sanitasi query FTS, join `reading_progress` untuk `last_read` dan badge progres. Endpoint `GET /api/authors`, `GET /api/tags`, `GET /api/series`, `GET /api/books/continue-reading`. |
| **DoD** | • p95 < 50 ms di 10.000 buku seed.<br>• Karakter khusus FTS (`"`, `*`, `-`, `:`) tidak menyebabkan 500.<br>• Pagination stabil (tanpa duplikat atau item terlewat). |

#### AB-018 · Download & akses cover
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** S · **Depends on** AB-005, AB-015 · **Status** `Done` |
| **Deskripsi** | `GET /api/books/{id}/file` → cek auth → 302 ke presigned GET (TTL 15 menit, `Content-Disposition` dengan nama file rapi; mode `inline` untuk reader dan `attachment` untuk download). `GET /api/books/{id}/cover` dengan `Cache-Control`. |
| **DoD** | • pdf.js bisa membaca via Range.<br>• Request tanpa login → 401.<br>• Nama file download aman (tanpa karakter ilegal). |

#### AB-019 · API progres baca
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** S · **Depends on** AB-003, AB-004 · **Status** `Done` |
| **Deskripsi** | `GET`/`PUT /api/books/{id}/progress` (`page`, `percentage`, `status`, `client_updated_at`), plus `POST` yang kompatibel dengan `sendBeacon`. Last-write-wins; status otomatis `reading` (> 0%) / `finished` (≥ 99%) kecuali di-set manual. |
| **DoD** | • Update dengan timestamp lebih lama tidak menimpa yang lebih baru (test multi-device).<br>• Validasi `page` ≤ `page_count` dan rentang `percentage`. |

#### AB-020 · API shelves
| Field | Isi |
| :--- | :--- |
| **Track** | OPS · **Estimasi** S · **Depends on** AB-003, AB-004 · **Status** `Done` |
| **Deskripsi** | CRUD `/api/shelves`, `POST/DELETE /api/shelves/{id}/books/{bookId}`, `GET /api/shelves/{id}/books` (memakai query katalog). Shelf publik bisa dilihat user lain secara read-only. |
| **DoD** | • Hanya pemilik yang bisa mengubah shelf (test 403).<br>• Nama shelf unik per user.<br>• Shelf publik milik user lain muncul di daftar. |

#### AB-021 · API bookmark, highlight & notes
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** M · **Depends on** AB-003, AB-004 · **Status** `Done` |
| **Deskripsi** | `GET /api/books/{id}/annotations` (semua bookmark, highlight, dan note milik user di buku itu dalam 1 request). CRUD `/api/bookmarks`, `/api/highlights` (page, color, quote, rects, is_public), `/api/notes` (highlight_id opsional, page, body, is_public). Sinkronisasi `highlights_fts` dan `notes_fts`. |
| **DoD** | • Validasi: `rects` JSON valid dan bernilai 0–1, warna sesuai enum, `page` ≤ `page_count`, maksimal 1 note per highlight, body ≤ 10.000 karakter.<br>• Satu bookmark per halaman (toggle idempoten).<br>• User hanya bisa mengubah anotasinya sendiri.<br>• Memuat 1.000 anotasi < 100 ms. |

#### AB-022 · API anotasi publik & moderasi
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** S · **Depends on** AB-021 · **Status** `Done` |
| **Deskripsi** | `GET /api/books/{id}/annotations/public` mengembalikan highlight publik (beserta note-nya) dan note halaman publik dari user lain, lengkap dengan `display_name` pemilik. `DELETE` oleh admin untuk anotasi publik milik siapa pun. Note pada highlight mengikuti visibilitas highlight. |
| **DoD** | • Anotasi privat tidak pernah bocor (test negatif).<br>• Reader tidak bisa mengubah atau menghapus anotasi publik orang lain (403).<br>• Admin bisa menghapus, dan tindakan tercatat di log audit. |

#### AB-023 · API pencarian, export & import anotasi
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** M · **Depends on** AB-009, AB-021 · **Status** `Done` |
| **Deskripsi** | `GET /api/annotations?q=&book=&color=&type=&cursor=` (lintas buku milik user, FTS pada quote dan body). `GET /api/books/{id}/annotations/export` → file `.md` (AB-009). `POST /api/annotations/import?dry_run=true` → pratinjau (cocokkan `book_sha256`, hitung added/skipped/failed); `POST /api/annotations/import` → simpan dengan mode merge, menjadi milik pengimpor dan privat. **Import parsial:** item valid disimpan, item error dilewati dan dilaporkan per item (nomor baris + alasan). |
| **DoD** | • Export lalu import ke user lain menghasilkan anotasi identik di posisi yang sama.<br>• Import ulang file yang sama → semua item `skipped` (idempoten).<br>• SHA-256 tidak cocok → 422 dengan pesan jelas.<br>• File dengan campuran item valid & error: item valid tersimpan, item error muncul di laporan `failed`.<br>• Seluruh item valid disimpan dalam 1 transaksi (tidak ada import setengah jadi jika server crash).<br>• Rate limit 30 request/menit per user; file > 5 MB → 413. |

---

### Wave 2 — Fitur Inti (Frontend)

#### AB-024 · UI login & proteksi route
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-010 · **Status** `Done` |
| **Deskripsi** | Halaman login, auth context (`/api/auth/me`), guard route (kembali ke halaman asal setelah login), guard admin, logout, halaman **profil** (ubah display name & ganti password). |
| **DoD** | • Pesan error untuk kredensial salah dan rate limit.<br>• Menu admin tersembunyi untuk reader. |

#### AB-025 · UI katalog & pencarian
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** M · **Depends on** AB-010 · **Status** `Done` |
| **Deskripsi** | Grid/list (awalnya grid, pilihan tersimpan), sorting, search debounce 300 ms tersinkron ke URL, filter penulis/tag/seri, infinite scroll, badge progres, bagian "Lanjutkan membaca". |
| **DoD** | • State pencarian bertahan saat refresh.<br>• Cover memakai lazy-load dan placeholder.<br>• Empty state dan error state tersedia. |

#### AB-026 · UI detail buku
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-010 · **Status** `Done` |
| **Deskripsi** | Cover, metadata, deskripsi, jumlah halaman, tombol Baca/Lanjutkan, Download, ubah status baca manual, tambah ke shelf, jumlah anotasi saya + tombol Export/Import anotasi. |
| **DoD** | • Aksi admin (edit/hapus) hanya terlihat oleh admin.<br>• Tombol Lanjutkan membuka halaman terakhir. |

#### AB-027 · UI upload PDF (admin)
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 (dipindah dari FE-1) · **Estimasi** M · **Depends on** AB-010 · **Status** `Done` |
| **Deskripsi** | Drag & drop multi-file, validasi ekstensi dan ukuran, **render cover halaman 1 via pdf.js di browser → JPEG maks. 600px**, PUT ke presigned URL dengan progress bar per file, panggil `complete`, tampilkan hasil per file: sukses, **"sudah ada" + link ke buku**, atau gagal (termasuk "PDF dilindungi password"). Maksimal 3 upload paralel. PDF ber-password dideteksi di client (pdf.js) sebelum upload bila memungkinkan. |
| **DoD** | • 10 file sekaligus berjalan dengan progress akurat.<br>• Kegagalan satu file tidak mengganggu yang lain; ada tombol retry.<br>• Cover tergenerate untuk PDF sampel. |

#### AB-028 · UI edit metadata + Fetch Info (admin)
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** M · **Depends on** AB-010 · **Status** `Done` |
| **Deskripsi** | Form edit metadata (penulis & tag multi-input dengan autocomplete, seri + nomor urut), ganti cover, tombol **Fetch Info** dengan pilihan field yang ingin diterapkan, hapus buku dengan dialog yang menampilkan **dampak penghapusan** (jumlah anotasi, user terdampak, shelf) dari `delete-impact`. |
| **DoD** | • Peringatan perubahan belum disimpan saat meninggalkan halaman.<br>• Fetch Info tidak menimpa field tanpa konfirmasi user.<br>• Dialog hapus menampilkan angka dampak dan meminta user mengetik judul buku untuk konfirmasi jika ada anotasi. |

#### AB-029 · UI manajemen user (admin)
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-010 · **Status** `Done` |
| **Deskripsi** | Tabel user, tambah user, ubah role/display name, reset password, hapus user (dialog menjelaskan bahwa seluruh data user, termasuk anotasi publik, ikut terhapus). |
| **DoD** | • Aksi destruktif memakai dialog konfirmasi.<br>• Error "admin terakhir" ditampilkan dengan jelas. |

#### AB-030 · UI shelves
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-010 · **Status** `Done` |
| **Deskripsi** | Daftar shelf di sidebar, buat/rename/hapus, toggle publik, halaman isi shelf (memakai komponen katalog), tambah/hapus buku dari kartu dan halaman detail. |
| **DoD** | • Optimistic update dengan rollback.<br>• Shelf publik milik orang lain tampil read-only. |

#### AB-031 · Sinkronisasi progres baca (FE)
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** M · **Depends on** AB-011 · **Status** `Done` |
| **Deskripsi** | Halaman `/read/:bookId`. Hook `useProgressSync`: debounce 5 detik dan kirim saat ganti halaman, flush via `sendBeacon` pada `pagehide`/`visibilitychange`, resume ke halaman terakhir, antrian offline sederhana. |
| **DoD** | • Device B melanjutkan dari posisi device A.<br>• Maksimal 1 request per 5 detik.<br>• Progres tidak hilang saat tab ditutup. |

#### AB-032 · Highlight engine (text selection → rect)
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** L · **Depends on** AB-011, AB-041 · **Status** `Done` |
| **Deskripsi** | Pendekatan seleksi mobile mengikuti hasil spike AB-041. Modul di `web/src/features/annotations/engine`: ubah seleksi teks pada text layer menjadi `{page, quote, rects}` dengan rect **dinormalisasi 0–1** (gabungkan rect per baris, dukung seleksi lintas baris), render layer highlight di slot overlay per halaman dengan 4 warna, hit-testing klik pada highlight. Deteksi halaman tanpa text layer (PDF scan). Dikembangkan dengan state lokal tanpa API. |
| **DoD** | • Posisi highlight tepat di semua zoom, tema, dan ukuran layar (test visual / snapshot).<br>• Seleksi lintas baris menghasilkan rect rapi tanpa tumpang tindih.<br>• Bekerja dengan seleksi sentuh di mobile.<br>• Halaman tanpa teks menampilkan info "tidak bisa di-highlight". |

#### AB-033 · UI bookmark, highlight & notes di reader
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** L · **Depends on** AB-032 · **Status** `Done` |
| **Deskripsi** | Toggle bookmark di toolbar (label opsional). Menu di bawah layar setelah seleksi: tombol **Tandai** dengan warna terakhir (D30), tambah note, salin; warna dan visibilitas publik diatur setelah highlight dibuat. Klik highlight untuk ubah warna, edit/hapus note, atau hapus highlight. Tambah note halaman. Panel samping dengan tab *Bookmark* dan *Highlight & Notes* (urut per halaman, klik untuk lompat). Render Markdown note yang aman (tanpa HTML mentah). Integrasi ke API AB-021 dengan optimistic update. |
| **DoD** | • Semua aksi CRUD tersimpan dan muncul kembali setelah reload.<br>• Panel bisa dipakai di mobile (bottom sheet) dan desktop (sidebar).<br>• Markdown note tersanitasi (test XSS). |

#### AB-034 · UI layer anotasi publik
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** S · **Depends on** AB-033 · **Status** `Done` |
| **Deskripsi** | Toggle "Tampilkan anotasi publik" di reader (awalnya mati, D32), render highlight publik dengan gaya berbeda (mis. garis bawah) beserta nama pemilik, tab *Publik* di panel, tombol hapus untuk admin. |
| **DoD** | • Anotasi publik read-only bagi non-pemilik.<br>• Toggle tersimpan per user (`localStorage`).<br>• Admin bisa menghapus dengan konfirmasi. |

#### AB-035 · Halaman "Semua Anotasi" + export/import UI
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** M · **Depends on** AB-010 · **Status** `Done` |
| **Deskripsi** | Halaman `/annotations`: daftar highlight & notes lintas buku, pencarian teks, filter buku/warna/tipe, klik untuk membuka reader di halaman tersebut. Dialog **Export** (unduh `.md`) dan **Import** (upload `.md` → pratinjau dry-run → konfirmasi → ringkasan added/skipped/failed). |
| **DoD** | • Pencarian debounce dan hasil berpaginasi.<br>• Pratinjau import menampilkan error per item dengan jelas.<br>• Komponen dialog export/import dipakai ulang di halaman detail buku (AB-026). |

---

### Wave 3 — Integrasi & Polish

#### AB-036 · Endpoint OPDS 1.2
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** M · **Depends on** AB-013, AB-017, AB-018 · **Status** `Cancelled` (D37) |
| **Deskripsi** | `/opds` dengan Basic Auth: root navigation, terbaru, per penulis, per tag, per seri, per shelf, OpenSearch + pencarian FTS, pagination `rel="next"`, link akuisisi `application/pdf` + cover/thumbnail. |
| **DoD** | • Feed lolos validator Atom/OPDS.<br>• Diuji di **KOReader** dan **Moon+ Reader**: browse, search, dan download berhasil.<br>• Kredensial salah → 401 + `WWW-Authenticate`. |

#### AB-037 · Security hardening
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 · **Estimasi** S · **Depends on** AB-013, AB-016, AB-023 · **Status** `Done` |
| **Deskripsi** | Security headers (CSP mengizinkan domain R2 + worker pdf.js), cek `Origin` pada request mutasi, batas body JSON, batas ukuran import 5 MB, verifikasi rate limit (login 5×/15 menit, upload & import 30/menit/user), cek `Origin` terhadap `APP_BASE_URL`, audit log aksi admin, `govulncheck` + `pnpm audit` di CI. |
| **DoD** | • Request mutasi cross-origin ditolak.<br>• securityheaders.com minimal **A**.<br>• Tidak ada vulnerability high/critical. |

#### AB-038 · Integrasi FE–BE & E2E
| Field | Isi |
| :--- | :--- |
| **Track** | OPS (+ semua track untuk bug fixing) · **Estimasi** L · **Depends on** seluruh Wave 2 · **Status** `Done` |
| **Deskripsi** | Matikan MSW dan auth stub, jalankan FE melawan backend asli + MinIO. Playwright E2E: login → upload PDF → cari → baca → progres tersimpan → bookmark → highlight + note → jadikan publik → user lain melihat → export → user lain import → muncul di posisi yang sama → shelf → logout; serta alur admin (kelola user, edit metadata, moderasi anotasi). |
| **DoD** | • Seluruh skenario E2E hijau di CI (viewport desktop & mobile).<br>• Contract test: respons asli sesuai OpenAPI.<br>• Bug blocker/critical = 0. |

#### AB-044 · Link undangan
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 + FE-1 · **Estimasi** M · **Depends on** AB-014, AB-024, AB-029 · **Status** `Done` |
| **Deskripsi** | Admin membuat link undangan sekali pakai (7 hari) di halaman Pengguna; yang membukanya membuat akun `reader` sendiri di `/invite` (PRD D38, `contract-change`). |
| **DoD** | • Link terpakai, dibatalkan, atau kedaluwarsa ditolak; satu link hanya menghasilkan satu akun walau dipakai bersamaan (test).<br>• Token tidak tersimpan dan tidak muncul di log atau URL permintaan (test).<br>• Alur lengkap hijau di browser, desktop dan mobile. |

#### AB-045 · Peran kontributor
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 + BE-2 + FE-1 · **Estimasi** M · **Depends on** AB-014, AB-016, AB-028, AB-029 · **Status** `Done` |
| **Deskripsi** | Peran `contributor`: upload buku, serta edit dan hapus buku unggahannya sendiri (PRD D39, `contract-change`). |
| **DoD** | • Mengelola buku orang lain ditolak server `403` di semua endpoint buku (test).<br>• Peran, sesi, dan data user lama tetap utuh setelah migrasi (test).<br>• Alur upload, edit, dan hapus hijau di browser, desktop dan mobile. |

#### AB-046 · Ulasan buku: rating & komentar
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 + FE-1 · **Estimasi** M · **Depends on** AB-015, AB-026, AB-045 · **Status** `Done` |
| **Deskripsi** | `reader` dan `contributor` memberi rating 1–5 dan komentar opsional di halaman detail buku; semua user yang login bisa membacanya (PRD D41, `contract-change`). |
| **DoD** | • Admin tidak bisa menulis ulasan: `403` dari server (test).<br>• Satu ulasan per user per buku; hanya pemiliknya yang bisa mengubahnya (test).<br>• Dampak hapus buku menyebut jumlah ulasan.<br>• Alur tulis, ubah, hapus, dan dibaca user lain hijau di browser, desktop dan mobile. |

#### AB-047 · Panel filter katalog
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 + FE-1 · **Estimasi** M · **Depends on** AB-017, AB-025 · **Status** `Done` |
| **Deskripsi** | Saring katalog menurut bahasa, tag, penulis, dan penerbit, beberapa nilai sekaligus: kartu di kanan katalog pada layar lebar, lembar filter yang sudah ada pada layar lebih sempit (PRD D42, `contract-change`). |
| **DoD** | • Nilai dalam satu filter digabung ATAU, antarfilter DAN; paginasi tetap tanpa duplikat (test).<br>• Tautan lama `/?tag=…`, `/?author=…`, dan `/?series=…` tetap berfungsi (test).<br>• Alur filter hijau di browser, desktop dan mobile. |

#### AB-048 · Filter rating di katalog
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 + FE-1 · **Estimasi** S · **Depends on** AB-046, AB-047 · **Status** `Done` |
| **Deskripsi** | Saring katalog menurut rata-rata rating ("4 ke atas") di panel dan lembar filter (PRD D42, `contract-change`). |
| **DoD** | • Hanya buku dengan rata-rata minimal nilai yang dipilih; buku tanpa ulasan tidak ikut (test).<br>• Bisa digabung dengan filter lain; paginasi tetap tanpa duplikat (test).<br>• Alur filter hijau di browser, desktop dan mobile. |

#### AB-049 · Aktivitas pengguna untuk admin
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 + FE-1 · **Estimasi** M · **Depends on** AB-019, AB-020, AB-023, AB-029 · **Status** `Done` |
| **Deskripsi** | Dari Kelola → Pengguna, admin membuka halaman satu user: buku bacaan dan progresnya, raknya, dan anotasinya, termasuk yang privat (PRD D43, `contract-change`, disetujui pemilik 2026-12-26). |
| **DoD** | • Endpoint baru hanya membaca dan hanya untuk `admin`: `contributor` dan `reader` mendapat `403` (test).<br>• Endpoint lama tidak berubah: isi privat orang lain tetap `404`, juga untuk admin (test).<br>• Membuka halaman ini tidak mengubah progres, "terakhir dibaca", atau data lain milik user itu (test).<br>• Alur lengkap hijau di browser, desktop dan mobile. |

#### AB-050 · PWA: aplikasi terbuka tanpa internet
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 + BE-1 · **Estimasi** M · **Depends on** AB-037, AB-038 · **Status** `Done` |
| **Deskripsi** | Manifest, ikon, dan service worker; aplikasi bisa dipasang dan terbuka tanpa internet dengan akun terakhir (PRD §3.G, D44). |
| **DoD** | • Setelah sekali dibuka online, aplikasi terbuka tanpa internet, juga di alamat dalam (test browser, build produksi).<br>• Deploy baru sampai ke pengguna tanpa halaman rusak atau versi yang tertahan; ada cara mematikan service worker dari server (test).<br>• Service worker tidak menyimpan jawaban `/api` atau URL bertanda tangan; setelah keluar atau ganti akun tidak ada data akun lama (test).<br>• Halaman yang butuh internet mengatakannya dengan jelas dan pulih sendiri saat online. |

#### AB-051 · Simpan buku untuk offline
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** L · **Depends on** AB-050 · **Status** `Done` |
| **Deskripsi** | Tombol "Simpan untuk offline", halaman buku offline, reader yang membaca dari perangkat, serta sinkronisasi progres dan anotasi (PRD §3.G, D44). |
| **DoD** | • Dua buku tersimpan bisa dibuka bergantian tanpa internet, dari awal aplikasi dibuka, dan semua halamannya terbaca (test browser).<br>• Progres, highlight, note, dan bookmark yang dibuat, diubah, atau dihapus offline sampai di server tepat sekali, juga setelah aplikasi ditutup (test).<br>• Simpan yang terputus, memori penuh, buku yang dihapus di server, dan sesi habis tidak merusak atau menghilangkan data tanpa pemberitahuan (test).<br>• Keluar akun menghapus buku offline, setelah memperingatkan bila ada yang belum terkirim (test).<br>• PDF besar (±100 MB) tidak membuat aplikasi kehabisan memori.<br>• Diuji pemilik di iPhone dalam mode pesawat. |

#### AB-052 · Buku offline mudah dikenali
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** S · **Depends on** AB-051 · **Status** `Done` |
| **Deskripsi** | Tanda bertulisan untuk buku yang tersimpan offline di semua daftar buku, dan rak otomatis "Offline" di halaman Rak (PRD §3.G, D45). |
| **DoD** | • Di Katalog (grid dan daftar), "Lanjutkan membaca", dan rak, buku yang tersimpan dikenali dari tulisan, tanpa perlu menyentuhnya.<br>• Rak "Offline" muncul sendiri di urutan pertama halaman Rak setelah buku pertama tersimpan, dan hilang bila kosong. Isinya semua buku yang tersimpan di perangkat itu, dan bisa dibuka online maupun offline (test browser).<br>• Tanda dan jumlahnya langsung berubah setelah buku selesai disimpan atau dihapus dari perangkat, juga dari tab lain (test).<br>• Pengguna tanpa buku offline tidak melihat rak atau tanda tambahan.<br>• Bundel awal tetap di bawah 200 KB. |

#### AB-053 · Urutan nomor seri di katalog
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 + FE-1 · **Estimasi** S · **Depends on** AB-017, AB-047 · **Status** `Done` |
| **Deskripsi** | Urutan `series` di `listBooks` dan pilihan "Nomor seri" di katalog, aktif otomatis saat satu seri dibuka (D46). `contract-change`, disetujui pemilik. |
| **DoD** | • Membuka satu seri menampilkan bukunya menurut nomor (#1, #2, #10; 1.5 di antara 1 dan 2) tanpa mengatur apa pun (test browser).<br>• Buku tanpa nomor di akhir, menurut judul; nomor yang sama diurutkan menurut judul.<br>• Paginasi cursor tidak melewatkan atau menggandakan buku (test).<br>• Pengguna tetap bisa memilih urutan lain, dan pilihannya bertahan di URL. |

#### AB-054 · Penerbit, tahun, dan seri dari PDF
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** M · **Depends on** AB-006, AB-016 · **Status** `Done` |
| **Deskripsi** | `internal/pdfmeta` membaca penerbit, tahun terbit, nama seri, dan nomor seri dari Info/XMP, dan upload menyimpannya (D47). |
| **DoD** | • Buku yang diunggah terisi penerbit, tahun, nama seri, dan nomor seri bila PDF-nya memuatnya (test dari berkas sampai database).<br>• Tanggal pembuatan berkas tidak dipakai sebagai tahun terbit.<br>• Nilai rusak atau terlalu panjang tidak menggagalkan upload.<br>• Info dari Google Books, Open Library, atau Crossref tidak menghapus seri dari PDF, dan yang kosong di sana tetap terisi dari PDF. |

#### AB-055 · Buku privat
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 + FE-1 · **Estimasi** L · **Depends on** AB-045, AB-049, AB-051 · **Status** `Done` |
| **Deskripsi** | Pilihan "Semua pembaca" atau "Hanya saya dan admin" per buku, saat upload dan di halaman edit (D48). `contract-change`: menunggu persetujuan pemilik sebelum merge. |
| **DoD** | • Buku privat hanya terlihat oleh pengunggahnya dan admin; bagi orang lain setiap endpoint menjawab sama seperti untuk buku yang tidak ada (test untuk setiap operasi yang menerima atau mengembalikan buku).<br>• Tidak bocor lewat pencarian, saran, jumlah di filter, rak publik, anotasi publik, ulasan, sampul, berkas, import/export, atau duplikat saat upload (test).<br>• Mengubah buku menjadi privat langsung berlaku untuk orang lain, dan salinan offline mereka dihapus begitu tersambung; mengubahnya kembali mengembalikan progres dan anotasi mereka (test).<br>• Pengunggah dan admin melihat tanda "Privat" di buku itu.<br>• Buku yang sudah ada tetap terlihat semua pembaca. |

#### AB-056 · Rak Offline saat penyimpanan gagal dibaca
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** S · **Depends on** AB-052 · **Status** `Done` |
| **Deskripsi** | Temuan ringan dari review AB-052: rak Offline tidak boleh menyatakan kosong, atau hilang, hanya karena penyimpanan perangkat sesekali gagal dibaca. |
| **DoD** | • Bila IndexedDB gagal atau tidak menjawab, daftar buku offline tidak dihapus, dan pengguna melihat pesan yang benar dengan "Coba lagi" (test).<br>• Buku tersimpan yang ternyata sudah dihapus di server hilang dari rak begitu dibuka (test).<br>• "Lanjutkan membaca" tidak melebar keluar layar pada 320 px dan huruf besar (test browser). |

#### AB-057 · Baca ulang info PDF untuk buku lama
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 · **Estimasi** M · **Depends on** AB-054 · **Status** `Done` |
| **Deskripsi** | Buku yang diunggah sebelum AB-054 dibaca ulang satu kali di latar belakang setelah deploy, dan hanya kolom yang kosong yang diisi (D49). |
| **DoD** | • Setelah deploy, penerbit, tahun, nama seri, dan nomor seri buku lama terisi dari PDF-nya tanpa tindakan siapa pun (test dari berkas sampai database).<br>• Nilai yang sudah ada tidak pernah berubah, juga bila diubah pengguna saat pembacaan berjalan (test).<br>• Setiap buku dibaca paling banyak sekali sampai berhasil; restart melanjutkan sisanya, dan berkas yang rusak, hilang, atau terlalu rumit tidak menghentikan buku lain atau diulang tanpa henti (test).<br>• Aplikasi langsung bisa dipakai saat deploy, upload tidak tertahan lama, dan memori tetap dalam batas yang sama dengan upload. |

#### AB-058 · Filter seri yang mudah ditemukan
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-053, AB-055, AB-056, AB-057 · **Status** `Done` |
| **Deskripsi** | Filter seri sudah ada, tetapi tersembunyi: di desktop hanya di menu opsi, di ponsel di tab terakhir. Letakkan di tempat yang langsung terlihat (D50). |
| **Rancangan** | Disetujui pemilik 2026-12-27: branch `ab-059-home-design` (gambar di `docs/rancangan/beranda/`, kode pratinjau di `web/src/app/dev/desain/beranda/`), gambar 17–20. Di ponsel baris "Seri" tepat di bawah kolom cari, di desktop kartu "Seri" paling atas di panel kanan. Seri yang dipilih menampilkan jumlah selesai dan tombol seperti "Mulai #4". |
| **DoD** | • Di desktop, "Seri" ada di panel filter di samping katalog; di ponsel, seri bisa dipilih tanpa membuka menu lebih dulu (test browser).<br>• Memilih seri langsung menampilkan bukunya menurut nomor.<br>• Tanpa buku berseri, tidak ada bagian kosong.<br>• Seri dari buku privat orang lain tidak muncul.<br>• Tampilan disetujui pemilik sebelum merge. |

#### AB-059 · Halaman Beranda
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 + BE-2 · **Estimasi** L · **Depends on** AB-058 · **Status** `Done` |
| **Deskripsi** | Halaman pertama setelah masuk, supaya Katalog hanya untuk mencari dan menelusuri (D51). Kontrak API disetujui pemilik (D54). Tiga PR: bundel awal, API, lalu halamannya. |
| **Rancangan** | Disetujui pemilik 2026-12-27: branch `ab-059-home-design` (gambar di `docs/rancangan/beranda/`, kode pratinjau di `web/src/app/dev/desain/beranda/`), arah 1 "buku dulu", gambar 01, 02, 05–08, 16, 21. **Belum ada di API:** buku berikutnya per seri dan jumlah selesai; tiga sampul pertama dan jumlah selesai per seri. **Bundel:** menu baru saja menaikkan bundel awal ke 200,6 KB (batas 200 KB), jadi langkah pertama adalah mengurangi kerangka atau `UserMenu` ±0,6 KB; panel dimuat saat dibuka. |
| **DoD** | • Beranda menjadi halaman pertama, dan "Lanjutkan membaca" pindah ke sana.<br>• Tautan katalog lama, termasuk yang memuat pencarian dan filter, tetap membuka hasil yang sama (test).<br>• Saat offline, Beranda menampilkan buku yang tersimpan di perangkat.<br>• Setiap bagian bisa ditindaklanjuti; bagian tanpa isi tidak ditampilkan.<br>• Hasilnya sesuai rancangan yang disetujui, dan tampilan akhirnya disetujui pemilik sebelum merge. |

#### AB-060 · Pencapaian membaca
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 + FE-1 · **Estimasi** L · **Depends on** AB-059 · **Status** `Done` |
| **Deskripsi** | Runtutan hari membaca, target harian, dan lencana di Beranda, supaya pengguna terdorong terus membaca (D52). Database baru menyimpan posisi terakhir per buku, jadi catatan membaca per hari harus dibuat dulu. Aturan dan kontrak API disetujui pemilik (D55), rinciannya di [rancangan-pencapaian.md](rancangan-pencapaian.md) beserta pembagian PR-nya. |
| **Rancangan** | Disetujui pemilik 2026-12-27: branch `ab-059-home-design` (gambar di `docs/rancangan/beranda/`, kode pratinjau di `web/src/app/dev/desain/beranda/`), gambar 09–15 dan 22. Sesuai gambar: satu halaman sehari cukup untuk runtutan, target harian terpisah, target awal 20 halaman (pilihan 5/10/20/30/50). **Belum ada di API:** halaman per hari menurut zona waktu, target tersimpan, runtutan kini dan terpanjang, hari libur terpakai, daftar lencana dan sisanya, penanda sudah dirayakan, tanggal mulai dan selesai buku. Catatan offline harus terkirim tanpa terhitung dua kali. |
| **DoD** | • Hari membaca dihitung menurut zona waktu pengguna, termasuk yang dibaca offline, tanpa terhitung dua kali (test).<br>• Melompat halaman atau membuka buku tanpa membaca tidak menambah pencapaian (test).<br>• Pencapaian tidak hilang atau berkurang bila buku dihapus atau menjadi privat.<br>• Hasilnya sesuai rancangan yang disetujui, dan tampilan akhirnya disetujui pemilik sebelum merge. |

#### AB-061 · Anotasi offline terkirim tepat sekali
| Field | Isi |
| :--- | :--- |
| **Track** | BE-1 + FE-2 · **Estimasi** M · **Depends on** AB-056 · **Status** `Done` |
| **Deskripsi** | Kiriman yang koneksinya putus bisa tiba di server setelah aplikasi mengirim ulang. Terbukti (branch `ab-051-send-once`, test di `offline.test.ts` dan `offline.spec.ts`): highlight dan catatan halaman tersimpan dua kali; highlight, catatan halaman, dan bookmark yang sudah dihapus muncul lagi; label baru bookmark tertimpa yang lama. Mengenali duplikat dari isinya ditolak: highlight baru beserta catatannya bisa hilang. **Disetujui pemilik (D53):** kunci unik per anotasi dari perangkat di header opsional `Idempotency-Key` pada tiga operasi pembuatan. Kunci dikenal dan item masih ada: `200` dengan item apa adanya. Item sudah dihapus: `410`, tidak ada yang dibuat. Header dipilih, bukan field, karena server versi lama mengabaikannya; field baru ditolaknya dengan 422 dan klien lalu membuang highlight. Migrasi `0007` menambah satu tabel kunci tanpa mengubah tabel lama. |
| **DoD** | • Semua test pembuktian di branch lulus tanpa `it.fails` dan `test.fail`.<br>• Teks catatan pengguna tidak pernah dibuang karena `410`.<br>• Klien lama dengan server baru, dan sebaliknya, tidak kehilangan data (test).<br>• Dua anotasi sah yang isinya sama tetap dua. |

#### AB-062 · Tombol darurat mode offline dan port e2e
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 + OPS · **Estimasi** S · **Depends on** AB-056 · **Status** `In Review` |
| **Deskripsi** | Dengan `SERVICE_WORKER=off`, `sw_off.js` kadang tertahan di `installed` selama worker lama masih aktif, jadi mode offline baru mati saat halaman berikutnya dibuka (diukur di Chromium, sama seringnya sebelum dan sesudah AB-056). Navigasi hanya menggantung bila debugger seperti Playwright menempel ke worker; itu sebabnya `offline.spec.ts:861` sesekali gagal (2 dari 120). Terpisah: e2e memakai port tetap 8140–8149, jadi dua worktree yang menjalankan e2e bersamaan saling menggagalkan. |
| **DoD** | • Pekerjaan worker lama yang menahan penggantian ditemukan, atau test menguji hasil yang sama tanpa bergantung padanya; bukan dengan jeda atau melonggarkan pemeriksaan.<br>• Lulus 200 ulangan di Chromium CI.<br>• Runbook §9 menyebut kapan `off` berlaku di perangkat, termasuk bila ada tab lain.<br>• Dicoba di iPhone.<br>• Dua e2e bersamaan di dua worktree sama-sama lulus. |

#### AB-063 · Perapian kiriman anotasi
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** M · **Depends on** AB-061 · **Status** `Done` |
| **Deskripsi** | Temuan kecil dari review AB-061 di `web/src/features/annotations/data/`: (1) `store.ts:909`: "Urungkan" penghapusan bookmark berlabel saat koneksi putus bisa menghilangkan labelnya, karena label kini dikirim terpisah; biarkan perubahan label menunggu di antrean. (2) Empat pengaman belum dijaga test: `!change.failed`, `sent.includes(ours.label)`, `!wasSent(attempt, note.body)`, dan `keep`. (3) Catatan penanda "Dihapus sebelum terkirim (…)" bisa tertinggal bila pengguna keluar akun sebelum selesai; hapus saat anotasi dimuat. Penanda itu privat dan tanpa teks pengguna, tetapi tampil di pencarian, ekspor, dan hitungan. (4) `overlay` di `changes.ts`: bookmark laptop tidak tampil sementara di ponsel setelah "Bookmark gagal disimpan". (5) Hitungan "belum terkirim" memuat penarikan yang tidak dikenali pengguna. (6) `store.ts`: satukan penarikan di `discard`, `discard-note`, dan `#sendBookmark`. |
| **DoD** | • Setiap butir (1)–(5) punya test yang merah tanpa perbaikannya.<br>• Uji acak dua perangkat tetap lulus dan mengenali `PATCH` yang jawabannya hilang sesudah aplikasi dibuka ulang.<br>• Penyederhanaan tidak mengurangi test yang ada. |

#### AB-064 · Test aktivitas pengguna terganggu test lain
| Field | Isi |
| :--- | :--- |
| **Track** | OPS · **Estimasi** XS · **Depends on** AB-049 · **Status** `Done` |
| **Deskripsi** | `e2e/tests/user-activity.spec.ts:38` membandingkan daftar rak sebelum dan sesudah, termasuk rak publik milik test lain yang berjalan bersamaan, jadi sesekali gagal saat `book_count` rak itu berubah. |
| **DoD** | • `stateOf` hanya membandingkan data milik pengguna test itu, tanpa melonggarkan pemeriksaannya.<br>• Gagal bila halaman admin benar-benar mengubah data pengguna itu. |

#### AB-065 · Label bookmark perangkat lain tertimpa saat offline
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** S · **Depends on** AB-063 · **Status** `Done` |
| **Deskripsi** | Dari review AB-063, sudah ada sejak sebelumnya: ponsel yang offline masih menampilkan bookmark lama, sementara di laptop bookmark itu sudah diganti yang lain di halaman yang sama. Bila labelnya diubah di ponsel, label dari laptop tertimpa tanpa pesan. `#sendBookmark` di `web/src/features/annotations/data/store.ts` tidak membandingkan id bookmark yang tersimpan. Variasinya: laptop menghapus bookmark lalu membuat yang baru berlabel, dan perubahan dari ponsel menimpanya, juga menjadi label kosong (seed 2001509). Uji acak mengecualikan kasus ini pada putaran dengan laptop menghapus; cabut pengecualiannya di tiket ini. |
| **DoD** | • Label dari laptop tidak tertimpa diam-diam; pengguna diberi tahu.<br>• Uji acak dua perangkat lulus untuk seed 5186 dengan 44 langkah. |

#### AB-066 · Posisi baca tertahan bila satu permintaan menggantung
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** S · **Depends on** AB-056 · **Status** `Done` |
| **Deskripsi** | Ditemukan saat menguji AB-063: `offline.spec.ts` "logging out sends what it can" gagal sekali di mobile, lalu lulus 20 kali. Menurut trace, permintaan posisi baca yang dimulai tepat sebelum jaringan berganti tidak pernah dijawab, dan `ProgressSync` terus menunggunya sehingga posisi baru tidak terkirim. Belum dibuktikan apakah ini hanya terjadi di test atau juga di ponsel yang berpindah jaringan. |
| **DoD** | • Dipastikan apakah pembaca bisa mengalaminya; bila ya, permintaan yang menggantung dibatasi waktunya dan posisi tetap terkirim.<br>• Bila hanya urutan di test, test-nya diperbaiki tanpa dilonggarkan. |

#### AB-067 · Dialog yang gagal dimuat tidak mengganti halaman
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-060 · **Status** `Done` |
| **Deskripsi** | Dari review PR #65: bila berkas dialog yang dimuat belakangan gagal diunduh di latar belakang, membukanya mengganti seluruh halaman dengan "Halaman gagal dimuat". Terjadi di halaman Pencapaian (`AchievementsPage.tsx`, "Ubah target harian"), dan `UsersPage.tsx` memakai pola yang sama. "Muat ulang" memulihkannya. |
| **DoD** | • Kegagalan memuat dialog menampilkan pesan singkat dan halamannya tetap ada, seperti `deferMenu`; menekan lagi mencoba ulang.<br>• Berlaku untuk semua dialog yang dimuat belakangan, dan komentar "dicoba lagi saat dibuka" sesuai kenyataan. |

#### AB-068 · Catatan yang dibuang saat penyimpanan masih antre tidak terkirim
| Field | Isi |
| :--- | :--- |
| **Track** | FE-2 · **Estimasi** S · **Depends on** AB-063 · **Status** `Done` |
| **Deskripsi** | Cacat privasi yang sudah ada sebelum AB-063: bila Simpan ditekan lalu teks dikosongkan sebelum penyimpanannya mulai berjalan (highlight-nya sendiri masih disimpan, atau tab lain memegang kunci catatan itu), teks itu tetap dikirim dan tidak ditarik. Di highlight publik, catatannya bisa dibaca orang lain. Sebab: `dropDraft` hanya mencatat penarikan bila draf sudah punya `attempt.idem`, sedangkan `#saveDraft` memakai teks yang diambil saat Simpan ditekan. |
| **DoD** | • Teks yang dibuang sebelum terkirim tidak pernah sampai ke server, atau ditarik bila sudah terkirim.<br>• Pesan formulir sesuai dengan yang tersimpan.<br>• Uji acak dua perangkat mencakup Simpan lalu buang saat penyimpanan masih antre. |

#### AB-069 · Nama pengunggah di halaman detail buku
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 + FE-1 · **Estimasi** S · **Depends on** AB-055 · **Status** `Done` |
| **Deskripsi** | Permintaan pemilik 2026-12-28 (D56): halaman detail buku menampilkan nama pengunggahnya, supaya jelas buku mana yang bisa disembunyikan sendiri. Untuk pengunggahnya sendiri tertulis bahwa itu unggahannya. `contract-change`: menunggu persetujuan pemilik sebelum merge. |
| **DoD** | • Semua yang boleh melihat bukunya melihat nama tampilan pengunggah; bukan email, id, atau perannya (test).<br>• Tanpa keterangan bila pengunggahnya tidak tercatat atau akunnya sudah dihapus.<br>• Tidak ada informasi baru tentang buku privat bagi orang lain (test).<br>• Tampilan disetujui pemilik. |

#### AB-070 · Rak otomatis "Buku Saya" untuk kontributor
| Field | Isi |
| :--- | :--- |
| **Track** | BE-2 + FE-1 · **Estimasi** M · **Depends on** AB-055, AB-069 · **Status** `Done` |
| **Deskripsi** | Permintaan pemilik 2026-12-28 (D57): kontributor yang mengunggah buku otomatis punya rak "Buku Saya" berisi semua buku unggahannya, supaya mudah mengelolanya. Seperti rak "Offline" (D45), raknya otomatis: isinya mengikuti unggahan, tidak bisa diubah nama, dihapus, atau dijadikan publik. `contract-change`: menunggu persetujuan pemilik sebelum merge. |
| **DoD** | • Muncul di halaman Rak dan sidebar begitu ada buku unggahan, termasuk yang diunggah sebelum fitur ini; tidak muncul bagi yang belum punya.<br>• Berisi semua buku unggahannya, privat maupun tidak, dengan tanda "Privat"; tidak pernah memuat buku orang lain, dan orang lain tidak bisa melihat raknya (test).<br>• Dari rak itu bukunya bisa langsung diedit, dijadikan privat, atau dihapus dengan cara yang sudah ada.<br>• Daftar panjang tetap cepat dan bisa diurutkan.<br>• Tampilan disetujui pemilik. |

#### AB-071 · Tampilan memuat saat aplikasi dibuka
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-050 · **Status** `Done` |
| **Deskripsi** | Permintaan pemilik 2026-12-29 (D58): saat aplikasi yang dipasang di layar utama dibuka, kadang layarnya kosong cukup lama. Tampilkan tanda memuat dengan kemajuannya sejak awal sampai halaman pertama siap. |
| **DoD** | • Penyebab layar kosong diukur (dibuka pertama kali, dibuka lagi, jaringan lambat, server tidak menjawab, offline) dan tiap tahap punya tampilan, termasuk layar awal sistem di iPhone.<br>• Kemajuannya sesuai yang benar-benar dimuat, tidak berhenti di tengah tanpa keterangan; gagal memuat memberi pesan dan jalan keluar.<br>• Terang dan gelap sesuai pilihan pengguna, tanpa kedipan atau pergeseran saat halaman muncul; membuka dengan cepat tidak menjadi lebih lambat.<br>• Tampilan disetujui pemilik. |

#### AB-072 · Judul buku privat di Beranda terpotong
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** XS · **Depends on** AB-059 · **Status** `Done` |
| **Deskripsi** | Laporan pemilik 2026-12-29 (iPhone): di "Lanjutkan membaca", baris buku kedua yang berlabel "Privat" terpotong di bagian bawah, baik labelnya maupun huruf judulnya (g, p). |
| **DoD** | • Label dan judul utuh, sejajar, dan judul panjang tetap dipotong dengan "…" di 320, 390, dan desktop, juga dengan ukuran teks besar.<br>• Tempat lain yang menaruh label di dalam judul satu baris diperiksa dan diperbaiki dengan cara yang sama.<br>• Test yang gagal sebelum perbaikan. |

#### AB-073 · Lambang dan tanda memuat langsung tampil saat dibuka
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-071 · **Status** `Done` |
| **Deskripsi** | Laporan pemilik 2026-12-29 (iPhone, LTE): sesudah AB-071, aplikasi dari layar utama masih putih kosong 2–3 detik sebelum lambang dan tanda memuat tampil. Pemilik ingin keduanya langsung tampil, walaupun setelah itu memuatnya lama. Sebab: putihnya `#ffffff`, bukan `#fdfefd` milik halaman, jadi HTML-nya sendiri belum sampai; `sw.js` menunggu server sampai 4 detik sebelum memberi halaman yang sudah tersimpan. |
| **DoD** | • Dengan salinan lengkap di perangkat, layar pembuka tampil tanpa menunggu server: server lambat, tidak menjawab, dan offline.<br>• Versi baru tetap sampai dengan sendirinya, tanpa membuang tulisan yang belum tersimpan dan tanpa berputar memuat ulang; `SERVICE_WORKER=off` tetap berlaku (uji ulang AB-062).<br>• Salinan yang tidak lengkap atau rusak tidak mengunci aplikasi; perubahan header (CSP) tetap sampai.<br>• Test yang gagal sebelum perbaikan, dan waktu tampil sebelum dan sesudah diukur. |

#### AB-074 · Sisa review layar pembuka
| Field | Isi |
| :--- | :--- |
| **Track** | FE-1 · **Estimasi** S · **Depends on** AB-073 · **Status** `Done` |
| **Deskripsi** | AB-073 digabungkan sebelum reviewnya selesai, atas permintaan pemilik. Review menyatakan kode aplikasinya aman; sisanya: satu e2e yang kadang macet (5 dari 116) dan beberapa celah kecil. |
| **DoD** | • `pwa.spec.ts` "a deploy reaches pages that are open…" tidak macet lagi dalam ≥ 100 ulangan, tanpa dilonggarkan.<br>• Halaman yang belum disentuh tetap pindah ke versi baru bila service worker barunya mengambil alih sebelum aplikasi berjalan.<br>• Berkas yang rusak di perangkat sembuh dengan "Muat ulang", juga pada "Halaman gagal dimuat" dan aplikasi yang tidak menyala tanpa tanda gagal.<br>• Navigasi tanpa salinan dan server diam punya batas waktu, dengan halaman galat yang bisa dimuat ulang.<br>• Mutasi yang lolos di review dijaga unit test. |

#### AB-039 · Deploy ke Railway
| Field | Isi |
| :--- | :--- |
| **Track** | OPS · **Estimasi** M · **Depends on** AB-012, AB-038 · **Status** `Done` |
| **Deskripsi** | Service Railway dari Dockerfile, volume `/data`, env var PRD §5, healthcheck `/healthz`, custom domain **`book.agamtech.id`** (record CNAME di DNS agamtech.id + HTTPS Railway), `APP_BASE_URL`, bucket R2 (buku & backup) + CORS yang hanya mengizinkan origin `https://book.agamtech.id`, auto-deploy dari `main`. Siapkan environment **staging** (domain Railway default) untuk Gate 3. |
| **DoD** | • `https://book.agamtech.id` dapat diakses dengan sertifikat valid.<br>• Staging berjalan dan dipakai untuk Gate 3.<br>• RAM idle **20–60 MB**, image **< 50 MB** terkompresi (bukti metrik Railway).<br>• Restart/redeploy tanpa kehilangan data; uji restore Litestream di production berhasil.<br>• `docs/runbook.md` mencakup deploy, rollback, dan restore. |

---

### Wave 4 — Release

#### AB-040 · UAT & rilis v1.0
| Field | Isi |
| :--- | :--- |
| **Track** | Semua · **Estimasi** S · **Depends on** AB-037, AB-039 · **Status** `Done` |
| **Deskripsi** | UAT di production terhadap seluruh fitur PRD §3 A–E, perbaikan bug minor, tag `v1.0.0`, changelog. |
| **DoD** | • Checklist UAT PRD §3 A–E lulus.<br>• Tag `v1.0.0` dan changelog tersedia.<br>• Tidak ada bug terbuka berprioritas tinggi. |

---

## 4. Ringkasan Tiket

| No Tiket | Judul | Track | Wave | Est. | Depends on | Status |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| AB-001 | Scaffold monorepo | OPS | 0 | S | — | Done |
| AB-002 | Kontrak API (OpenAPI) + mock | BE-1 + FE-1 | 0 | M | — | Done |
| AB-003 | Layer DB, migrasi & FTS5 | BE-1 | 1 | M | 001 | Done |
| AB-004 | Config, health & auth stub | BE-1 | 1 | S | 001 | Done |
| AB-005 | Storage client (R2 + local) | BE-2 | 1 | M | 001 | Done |
| AB-006 | Ekstraktor metadata PDF | BE-2 | 1 | M | 001 | Done |
| AB-007 | Client Fetch Info | BE-2 | 1 | S | 001 | Done |
| AB-008 | Dockerfile + entrypoint | OPS | 1 | M | 001 | Done |
| AB-009 | Codec Markdown anotasi | OPS | 1 | M | 001 | Done |
| AB-010 | Fondasi frontend | FE-1 | 1 | M | 001, 002 | Done |
| AB-011 | PDF reader core | FE-2 | 1 | L | 001 | Done |
| AB-041 | Spike seleksi teks mobile | FE-2 | 1 | S | 011 | Done |
| AB-042 | Design system shadcn/ui | FE-1 | 1 | M | 010, 011 | Done |
| AB-043 | Penyesuaian kontrak & fondasi Wave 2 | BE-1 | 2 | S | 003, 007, 009 | Done |
| AB-012 | Litestream & uji restore | OPS | 2 | S | 008 | Done |
| AB-013 | Autentikasi backend | BE-1 | 2 | L | 003, 004 | Done |
| AB-014 | API manajemen user | OPS | 2 | S | 013 | Done |
| AB-015 | API CRUD buku & metadata | BE-2 | 2 | M | 003, 004, 005, 007 | Done |
| AB-016 | API upload PDF (presigned) | BE-2 | 2 | L | 005, 006, 015 | Done |
| AB-017 | API katalog & FTS5 | BE-2 | 2 | M | 003, 004 | Done |
| AB-018 | Download & akses cover | BE-2 | 2 | S | 005, 015 | Done |
| AB-019 | API progres baca | BE-1 | 2 | S | 003, 004 | Done |
| AB-020 | API shelves | OPS | 2 | S | 003, 004 | Done |
| AB-021 | API bookmark, highlight & notes | BE-1 | 2 | M | 003, 004 | Done |
| AB-022 | API anotasi publik & moderasi | BE-1 | 2 | S | 021 | Done |
| AB-023 | API pencarian, export & import anotasi | BE-1 | 2 | M | 009, 021 | Done |
| AB-024 | UI login & proteksi route | FE-1 | 2 | S | 010 | Done |
| AB-025 | UI katalog & pencarian | FE-1 | 2 | M | 010 | Done |
| AB-026 | UI detail buku | FE-1 | 2 | S | 010 | Done |
| AB-027 | UI upload PDF + cover client | BE-2 | 2 | M | 010 | Done |
| AB-028 | UI edit metadata + Fetch Info | FE-1 | 2 | M | 010 | Done |
| AB-029 | UI manajemen user | FE-1 | 2 | S | 010 | Done |
| AB-030 | UI shelves | FE-1 | 2 | S | 010 | Done |
| AB-031 | Sinkronisasi progres (FE) | FE-2 | 2 | M | 011 | Done |
| AB-032 | Highlight engine | FE-2 | 2 | L | 011, 041 | Done |
| AB-033 | UI bookmark, highlight & notes | FE-2 | 2 | L | 032 | Done |
| AB-034 | UI layer anotasi publik | FE-2 | 2 | S | 033 | Done |
| AB-035 | Halaman Semua Anotasi + export/import UI | FE-1 | 2 | M | 010 | Done |
| AB-036 | Endpoint OPDS 1.2 | BE-2 | 3 | M | 013, 017, 018 | Cancelled |
| AB-037 | Security hardening | BE-1 | 3 | S | 013, 016, 023 | Done |
| AB-038 | Integrasi FE–BE & E2E | OPS + semua | 3 | L | Wave 2 | Done |
| AB-039 | Deploy ke Railway | OPS | 3 | M | 012, 038 | Done |
| AB-040 | UAT & rilis v1.0 | Semua | 4 | S | 037, 039 | Done |
| AB-044 | Link undangan | BE-1 + FE-1 | 3 | M | 014, 024, 029 | Done |
| AB-045 | Peran kontributor | BE-1 + BE-2 + FE-1 | 3 | M | 014, 016, 028, 029 | Done |
| AB-046 | Ulasan buku: rating & komentar | BE-1 + FE-1 | 3 | M | 015, 026, 045 | Done |
| AB-047 | Panel filter katalog | BE-2 + FE-1 | 3 | M | 017, 025 | Done |
| AB-048 | Filter rating di katalog | BE-2 + FE-1 | 3 | S | 046, 047 | Done |
| AB-049 | Aktivitas pengguna untuk admin | BE-1 + FE-1 | 3 | M | 019, 020, 023, 029 | Done |
| AB-050 | PWA: aplikasi terbuka tanpa internet | FE-2 + BE-1 | 3 | M | 037, 038 | Done |
| AB-051 | Simpan buku untuk offline | FE-2 | 3 | L | 050 | Done |
| AB-052 | Buku offline mudah dikenali | FE-2 | 3 | S | 051 | Done |
| AB-053 | Urutan nomor seri di katalog | BE-2 + FE-1 | 3 | S | 017, 047 | Done |
| AB-054 | Penerbit, tahun, dan seri dari PDF | BE-2 | 3 | M | 006, 016 | Done |
| AB-055 | Buku privat | BE-2 + FE-1 | 3 | L | 045, 049, 051 | Done |
| AB-056 | Rak Offline saat penyimpanan gagal dibaca | FE-2 | 3 | S | 052 | Done |
| AB-057 | Baca ulang info PDF untuk buku lama | BE-2 | 3 | M | 054 | Done |
| AB-058 | Filter seri yang mudah ditemukan | FE-1 | 3 | S | 053, 055, 056, 057 | Done |
| AB-059 | Halaman Beranda | FE-1 + BE-2 | 3 | L | 058 | Done |
| AB-060 | Pencapaian membaca | BE-2 + FE-1 | 3 | L | 059 | Done |
| AB-061 | Anotasi offline terkirim tepat sekali | BE-1 + FE-2 | 3 | M | 056 | Done |
| AB-062 | Tombol darurat mode offline dan port e2e | FE-1 + OPS | 3 | S | 056 | In Review |
| AB-063 | Perapian kiriman anotasi | FE-2 | 3 | M | 061 | Done |
| AB-064 | Test aktivitas pengguna terganggu test lain | OPS | 3 | XS | 049 | Done |
| AB-065 | Label bookmark perangkat lain tertimpa saat offline | FE-2 | 3 | S | 063 | Done |
| AB-066 | Posisi baca tertahan bila satu permintaan menggantung | FE-2 | 3 | S | 056 | Done |
| AB-067 | Dialog yang gagal dimuat tidak mengganti halaman | FE-1 | 3 | S | 060 | Done |
| AB-068 | Catatan yang dibuang saat penyimpanan masih antre tidak terkirim | FE-2 | 3 | S | 063 | Done |
| AB-069 | Nama pengunggah di halaman detail buku | BE-2 + FE-1 | 3 | S | 055 | Done |
| AB-070 | Rak otomatis "Buku Saya" untuk kontributor | BE-2 + FE-1 | 3 | M | 055, 069 | Done |
| AB-071 | Tampilan memuat saat aplikasi dibuka | FE-1 | 3 | S | 050 | Done |
| AB-072 | Judul buku privat di Beranda terpotong | FE-1 | 3 | XS | 059 | Done |
| AB-073 | Lambang dan tanda memuat langsung tampil saat dibuka | FE-1 | 3 | S | 071 | Done |
| AB-074 | Sisa review layar pembuka | FE-1 | 3 | S | 073 | Done |

### Beban per Track (1 agent per track)

| Track | Tiket | Total |
| :--- | :--- | :---: |
| BE-1 | 002*, 003, 004, 043, 013, 014, 019, 021, 022, 023, 037 | ±8 hari |
| BE-2 | 005, 006, 007, 015, 016, 017, 018, 036 | ±8 hari |
| FE-1 | 002*, 010, 024, 025, 026, 027, 028, 029, 030, 035 | ±7,5 hari |
| FE-2 | 011, 041, 031, 032, 033, 034 | ±8 hari |
| OPS | 001, 008, 009, 012, 020, 038, 039 | ±6,5 hari |

\* AB-002 dikerjakan berpasangan (±0,5 hari per orang).

> **Catatan penyeimbangan:** FE-2 adalah *critical path* karena rantai AB-011 → AB-041 → AB-032 → AB-033 → AB-034 berurutan. Jika FE-1 selesai lebih awal, FE-1 bisa mengambil **AB-031** (sync progres) agar FE-2 fokus ke anotasi. Jika BE-1 tertinggal, **AB-022** bisa dipindah ke OPS.

---

## 5. Catatan Handoff dari Wave 0

Temuan review yang tidak memblok merge, tetapi **wajib ditangani** oleh tiket berikut:

| Untuk tiket | Catatan |
| :--- | :--- |
| AB-004, AB-003, AB-005 | Tambahkan field ke `internal/app.Deps` (hanya menambah) dan wiring di `cmd/server/main.go`. Package infrastruktur di `Deps` tidak boleh mengimpor package fitur. Pakai `internal/httpx` untuk semua respons error. |
| AB-008 | Image Go di Dockerfile harus ≥ versi pada baris `go` di `go.mod` (sekarang 1.26.12). Jalankan `pnpm --dir web build` sebelum `go build`; output SPA ada di `web/dist/app`. |
| AB-009, AB-023 | Ikuti aturan escaping & penamaan `page_note` di `testdata/annotations/README.md`. Link check saat import dijalankan pada destination yang **sudah di-unescape**, agar `[x](<https://…>)` yang dibuat via API tetap bisa di-import ulang. Langkah `page_out_of_range` butuh `page_count` (validasi di AB-023, bukan `Decode`). |
| AB-010 | Aktifkan MSW lewat `@/mocks/browser` saat `VITE_USE_MOCK=1`. Interceptor 401 hanya redirect untuk `code: unauthorized`. Perbaiki juga dev plugin `mockPublic` di `web/vite.config.ts`: `decodeURIComponent` dibungkus try/catch → `next()`. |
| AB-011 | Mock `getBookFile` mengarah ke `/mock-assets/sample.pdf` (dev only, tanpa dukungan Range). |
| AB-013 | IP klien = entri **paling kanan** `X-Forwarded-For`; wajib ada test bahwa XFF palsu tidak bisa melewati kunci login. Cookie di-set ulang saat session diperpanjang (maks. 1×/jam). |
| AB-016, AB-027 | Ikuti tabel siklus hidup session upload & `cover_status` di `api/paths/uploads.yaml`; bucket rate limit upload = 2 request per file, antrian wajib menghormati `Retry-After`. |
| AB-021 | Validasi rect di dalam halaman (`x+w ≤ 1`, `y+h ≤ 1`) dan aturan link note (`http:`, `https:`, `mailto:`, `#`). |
| OPS (opsional) | `gen-msw-handlers.mjs`: tambah tie-break panjang segmen pada comparator route. |

### Dari review Wave 1

| Untuk tiket | Catatan |
| :--- | :--- |
| AB-024 (dari AB-010) | Abaikan atau batalkan 401 dari request yang dimulai sebelum login, supaya user yang baru login tidak dikeluarkan (`web/src/app/session.ts`). Pakai `returnPath(location.search)` setelah login dan kosongkan query cache saat logout. Tambah test yang me-render `<App />` dan membuktikan `connectSession` terpasang. |
| AB-038 (dari AB-010) | Halaman error route menghilangkan AppShell dan fokus: pasang ErrorBoundary di dalam AppShell atau tambah tautan ke katalog. Kembalikan fokus saat toast ditutup dengan keyboard (`web/src/components/Toaster.tsx`). Uji di Safari/iOS dan Firefox; AB-010 baru diuji di Chromium. |
| AB-003 (dari AB-008) | Wajib menghapus toleransi `/healthz` 503 bertanda `TODO(AB-003)` di `scripts/docker-smoke.sh` (file OPS, izin koordinator sudah diberikan), supaya DB yang gagal dibuka memerahkan `ci-docker`. |
| AB-012 (dari AB-008) | Bila DB sudah ada tetapi bucket backup salah, container tetap jalan dan Litestream hanya menulis `sync error`: tulis cara memantaunya di runbook. SIGTERM saat restore awal belum diteruskan. Sebutkan `make docker-build` dan `make docker-check` di README. |
| AB-039 (dari AB-008) | Server memakai maks. 8 detik untuk shutdown, lalu Litestream melakukan sync terakhir: periksa dan atur masa draining Railway (usul ≥ 20 detik). Pantau RAM idle terhadap target 20–60 MB; proses Litestream terukur ±49 MB RSS sebelum DB aktif. |
| AB-015 (dari AB-005) | Pakai UUID baru untuk tiap penggantian cover, lalu hapus yang lama. `Storage.Put` tidak berhenti saat context batal bila reader-nya memblokir: baca cover ke memori dulu (ukuran dibatasi) atau pasang read deadline. |
| AB-016 (dari AB-005) | Presigned PUT tidak membatasi ukuran: periksa dengan `Stat`. Berikan `Info.ETag` objek yang diperiksa ke `Copy`, karena URL PUT masih berlaku setelahnya. `Open` tidak bisa seek, jadi stream ke file sementara di disk untuk AB-006. Job yatim memakai `List(UploadsPrefix)` dan umur objek, bukan hanya tabel sesi. `Stat` pada bucket yang salah juga menghasilkan `ErrNotFound`: bedakan dari `upload_incomplete`. |
| AB-018 (dari AB-005) | Bersihkan nama file sebelum mengisi `ContentDisposition` (storage menolak karakter kontrol). Range `Offset+Length` yang overflow gagal di R2: validasi angka dari klien. |
| AB-037 (dari AB-005) | CSP perlu mengizinkan host R2 di `connect-src` dan `img-src`. |
| AB-039 (dari AB-005) | Uji di R2 asli: `x-amz-copy-source-if-match`, `response-content-disposition`, dan Content-Type yang ditandatangani. Terapkan `deploy/r2-cors.json` (format wrangler) dan tambahkan origin staging. Periksa `R2_BUCKET` benar saat deploy. |
| AB-021 (dari AB-009) | Pakai `mdcodec.HasUnsafeLink` untuk body note, dan tolak body atau quote yang kosong setelah `mdcodec.NormalizeText`, supaya semua yang bisa dibuat juga bisa di-import. |
| AB-023 (dari AB-009) | Batasi jumlah `Decode` bersamaan (semaphore 1–2) dan ukuran laporan import (file 1 MB bisa memuat ±65 ribu item error). Bandingkan duplikat pada teks yang sudah dinormalisasi. Batas import naik ke 5 MB (D31); export di atas batas itu memberi peringatan. |
| AB-033, AB-034, AB-035 (dari AB-009) | Renderer Markdown note wajib punya allow-list protokol sendiri, dengan test untuk `<javascript:alert(1)>` dan link referensi `[a]: javascript:alert(1)`; keduanya lolos aturan import. Quote dan label dirender sebagai teks polos, bukan Markdown. |
| AB-012 (dari AB-003) | Tulis di runbook cara membangun ulang indeks FTS: `INSERT INTO <tabel>_fts(<tabel>_fts) VALUES('rebuild')`. SIGKILL saat beban tulis berat kehilangan tulisan sekitar 1 detik terakhir (perkiraan dari `sync-interval`): tentukan nilai yang bisa diterima. |
| AB-013 s/d AB-023 (dari AB-003) | Di dalam `db.Write` pakai hanya `tx` dan ctx yang sama, jangan memanggil R2/HTTP, dan jangan `Write` bersarang. INSERT/UPDATE teks terindeks/DELETE pada `books`, `highlights`, `notes` serta DELETE `users` wajib lewat helper `internal/db`, tanpa upsert. Periksa keberadaan buku di transaksi yang sama (404, bukan error FK 500). Tambah indeks kolom FK (mis. `highlights.user_id`, `notes.user_id`, `shelf_books.book_id`) lewat migrasi track sendiri bila perlu. |
| AB-017 (dari AB-003) | Ukur p95 di mesin senggang: prefix 1 huruf dengan 4 klien paralel terukur 105–148 ms (mesin sibuk). Pertimbangkan panjang prefix minimum. |
| AB-023 (dari AB-003) | Import parsial: pakai `SAVEPOINT` → `ROLLBACK TO` → `RELEASE` per item di dalam satu `db.Write`; error yang diabaikan tanpa savepoint bisa membuat sebagian data tersimpan. |
| AB-018 (dari AB-011) | Satu sesi baca memanggil `getBookFile` sekali per range (±256 KB), dan PDF dengan page tree datar bisa meminta ratusan range saat dibuka: endpoint harus tahan request beruntun dan jangan diberi rate limit ketat. |
| AB-027 (dari AB-011) | Impor `loadPdfjs` dan `documentOptions` langsung dari `reader/pdf/pdfjs`, supaya komponen dan CSS reader tidak ikut. |
| AB-031 (dari AB-011) | `initialPage` hanya dibaca saat dokumen dibuka: tunggu progres sebelum me-mount reader. Coba lagi range yang gagal saat event `online`. 401 dari berkas belum mengarahkan ke login. |
| AB-032 (dari AB-011) | Slot overlay punya stacking context sendiri, jadi `mix-blend-mode` tidak menembus canvas: pakai warna alpha atau ubah slot. Pakai hit-testing berbasis koordinat, karena anak dengan `pointer-events: auto` memblokir seleksi. Seleksi panjang hanya mempertahankan halaman kedua ujungnya: batasi per halaman atau pertahankan rentangnya. |
| AB-033 (dari AB-011) | Toolbar reader di 360 px sudah dua baris bila PDF punya outline: rapikan sebelum menambah tombol bookmark. |
| AB-037 (dari AB-011) | CSP untuk reader: `worker-src 'self'`, `'wasm-unsafe-eval'` (JPEG2000/JBIG2), mungkin `font-src data: blob:`. Perkiraan, belum diuji dengan CSP aktif. |
| AB-038 (dari AB-011) | Seleksi, geometri text layer, dan virtualisasi reader baru diuji lewat script sekali jalan: masukkan ke E2E. |
| AB-013 s/d AB-023 (dari AB-003) | Panggil `dbtest.CheckFTS` di setiap test yang menulis `books`, `highlights`, atau `notes`: tulis teks terindeks tanpa helper tetap merusak indeks tanpa error. |
| AB-016 (dari AB-006) | Stream objek R2 ke file sementara di disk (bukan tmpfs) lalu panggil `pdfmeta.Extract`, satu per satu. RAM mengikuti jumlah objek PDF, bukan ukuran file: di atas ±10.000 halaman atau ±120 ribu elemen tag puncaknya melewati 80 MB (sediakan ruang sampai ±200 MB). `ErrPasswordRequired` → `password_protected`, `ErrInvalidPDF` → `invalid_pdf`. `ErrResourceLimit` bisa sementara: 5xx, pertahankan sesi dan objek, batasi jumlah percobaannya. `ErrTooComplex` permanen, dengan kode error dari AB-043 (D34). |
| AB-012 (dari AB-006) | Set `GOMEMLIMIT` di service Railway. |
| AB-015 (dari AB-007) | Bila admin hanya mengirim `title`/`author`, jangan sertakan ISBN tersimpan: ISBN mengalahkan judul. Pakai judul buku dari DB agar `ErrNoQuery` tidak terjadi. `ErrUnavailable` → 502; catat `Result.Warnings` ke log. Teks batas waktu diselaraskan di AB-043. API key Google Books disediakan pemilik (D28). |
| AB-028 (dari AB-007) | `description` kandidat adalah teks polos: jangan dirender sebagai HTML. |
| AB-037 (dari AB-007) | Bila cover kandidat ditampilkan, `img-src` perlu `covers.openlibrary.org` dan `books.google.com` (mungkin juga `archive.org` karena redirect). |
| AB-039, AB-040 (dari AB-007) | Fetch Info belum pernah diuji terhadap API asli: coba satu ISBN dan satu judul+penulis di Open Library dan Google Books (dengan API key pemilik). |
| AB-023 (dari AB-003) | Pakai `db.Savepoint` per item import. Jangan `recover` panic di dalam `db.Write`: perubahan item yang panic ikut tersimpan. |
| AB-012, AB-039 (dari AB-003) | Server tidak bisa start bila volume benar-benar penuh (server yang sudah berjalan tetap melayani baca): pantau sisa ruang volume dan tulis langkah pemulihannya di runbook. |
| AB-017 (dari AB-003) | Ukuran ulang di mesin lebih senggang: p95 9–29 ms untuk 1 klien, 51–84 ms untuk 4 klien paralel. `mmap_size` 64 MB menurunkan p95 paralel dari 84 ke 24 ms (sekali ukur, dampak RAM belum diukur). |
| AB-012 (dari AB-008) | Runbook: file DB korup membuat container terus gagal start, karena restore hanya jalan bila file DB tidak ada: pindahkan dulu file rusaknya. Request yang menggantung saat shutdown membuat exit code 1 walau data tetap tereplikasi (terukur 8,2 detik). |
| AB-032 (dari AB-041) | Uji beberapa seleksi berturut-turut dalam satu sesi di ponsel asli: halaman uji spike membuka ulang reader di tiap langkah, jadi masalah semacam itu belum teruji. |
| AB-015 (dari AB-007) | Rapikan di `internal/enrich` saat mengerjakan tiket ini: lewati kata tanpa huruf/angka saat membentuk `intitle:`/`inauthor:`, laporkan error bila `docs` bukan array, dan tambah test untuk penyaringan majalah serta penerbit cadangan. |
| OPS / AB-037 (dari AB-006) | CI hanya menjalankan test memori PDF dengan `-race` (batas 120 MB). Tambah langkah `go test -run TestMemoryBigFiles ./internal/pdfmeta` tanpa `-race` supaya batas 80 MB ikut terjaga, dan kecilkan subtest "tagged" (puncak 67–78 MB) agar tidak rapuh. |
| AB-023 (dari AB-009) | Perjelas `testdata/annotations/README.md` (`contract-change`): langkah 8 tidak mengecek link referensi dan autolink yang ter-escape, itu tugas renderer; dan jaminan round-trip di §2 punya pengecualian (note dengan link tidak aman, export > 1 MB, normalisasi CRLF dan baris baru di label). |
| Semua halaman FE Wave 2 (dari AB-042) | Sisa ruang bundle awal tinggal ±1–5 KB gzip di halaman terbesar (diukur 2026-12-23: 195–199 dari 200 KB). Lazy-load dialog/sheet yang berat; opsi lain: lazy-load AppShell supaya login tidak ikut memuatnya. |
| AB-032 (dari AB-042) | Lapisan teks pdf.js memakai huruf pengganti, jadi batas highlight di tengah baris bisa meleset beberapa piksel pada PDF nyata. Seleksi dengan seret mouse kadang kosong pada sebagian baris (6 dari 21 di zoom 100%, juga di versi sebelum AB-042); cari sebabnya sebelum membangun engine. Highlight berupa tombol menghalangi seleksi teks di bawahnya. |
| AB-037 (dari AB-042) | `style-src 'self'` memblokir `<style>` yang disisipkan saat runtime (dugaan: sonner dan penguncian scroll Radix): perlu nonce/hash atau `'unsafe-inline'` untuk style. |
| AB-024, AB-031 (dari AB-042) | AB-024: tambah "Keluar" di `UserMenu`. AB-031: isi `title` dan halaman awal di `ReaderPage`. |
| AB-038 (dari AB-042) | Uji di HP kelas bawah: `touchmove` non-passive di area scroll reader bisa menunda awal scroll. Toast tidak berhenti saat mendapat fokus keyboard. |
| AB-003 (sisa, dari PR #12) | Pembatalan context tidak memotong tunggu `busy_timeout` di dalam SQLite: SIGTERM saat start bisa tertunda ±5 detik. Dampak kecil; tangani bila mengganggu di AB-039. |
| AB-032 (dari AB-041) | Saat menjalankan uji wajib di laporan spike: pakai Safari di iPhone dan catat versinya. Bila A, B, atau D gagal bersama E, ulangi C di halaman putar. |
| AB-038 (sisa, dari review AB-042) | Halaman yang sudah lebih kecil dari ukuran pas melompat ke ukuran pas pada cubitan pertama; usulan (belum diuji): `Math.min(fitWidth, fitPage, from)` di `onPinch`. Test tata letak bilah reader di 768–1024 px perlu masuk E2E karena test sekarang hanya mencocokkan teks CSS. Uji ketuk dua kali dan cubit di Safari iOS dan Android asli. |
| AB-039 (dari AB-042) | `THIRD_PARTY_NOTICES.txt` baru memuat shadcn dan font; tambahkan pustaka npm lain yang ikut di-bundle (React, Radix, pdf.js). |
| AB-032 (syarat wajib, dari AB-041) | Uji di Android Chrome asli belum dilakukan di spike; pemilik menyetujui pemindahannya ke sini pada 2026-12-22. AB-032 tidak boleh `Done` sebelum daftar uji wajib di `docs/spikes/mobile-selection.md` lolos di Android dan iPhone. **Terpenuhi:** pemilik menyatakan OK di kedua ponsel pada 2026-12-23. Sisa syarat merge: persetujuan tampilan Kelompok 3. |
| AB-023 (dari ukuran 2026-12-23) | `Decode` file 5 MB terburuk memakai puncak ±52 MB heap dan bisa menghasilkan ±370 ribu item error; belum termasuk database dan JSON laporan. Proses satu import pada satu waktu dan batasi jumlah error yang disimpan. |
| AB-024, AB-013, AB-014 (D27) | AB-014 menyalakan penanda saat admin membuat user atau me-reset password; AB-013 mematikannya saat user mengganti password; AB-024 menampilkan sarannya, bisa ditutup. |
| AB-039 (dari wawancara) | Akun Railway, bucket R2, akses DNS `agamtech.id`, dan API key Google Books belum ada: tulis panduan penyiapannya untuk pemilik sebelum tiket ini mulai. |
| AB-015, AB-039 (dari AB-043) | Key Google Books yang salah hanya terlihat sebagai `google_books: status 400` di `Result.Warnings`: AB-015 wajib mencatatnya ke log. AB-039 mengisi `GOOGLE_BOOKS_API_KEY` di Railway. |
| AB-012 (dari review AB-043) | `go test -run` pada langkah "memory and time limits" di `ci.yml` tetap hijau bila salah satu test diganti nama: periksa bahwa kedua test benar-benar lulus (`--- PASS:`). |
| AB-015 (dari review AB-043) | Schema menyebut `query` pada respons `enrichBook` sebagai query yang dikirim ke provider, padahal bila ISBN valid, `title`/`author` tetap terisi walau tidak dicari: usulkan perjelasan teks kontrak ke koordinator. |
| AB-015 (dari AB-024) | `TestHostileJSON/items` di `internal/enrich` memakai batas waktu 3 detik dan pernah gagal (3,6 detik) saat mesin sibuk: pisahkan batas waktunya dari `-race` dan beban mesin seperti pada test import AB-043, jangan sekadar dinaikkan. |
| AB-031 (dari AB-024) | Reader, termasuk `/dev/reader`, sekarang menunggu `getMe`: jalankan dengan `dev:mock` atau server Go. |
| AB-025, AB-026, AB-029, AB-030, AB-035 (dari AB-024) | Di dalam `RequireUser`, `useCurrentUser().data` sudah terisi. Halaman admin cukup dipasang di `adminRoutes`. `PasswordField` bisa dipakai ulang di AB-029. |
| AB-014 (dari AB-013) | Pakai ulang `HashPassword`, `defaultDisplayName`, `validEmail`, `normalizeEmail`, dan `httpx.DecodeJSON`. Reset password menghapus session user di transaksi yang sama. `PATCH /api/auth/me` (`updateMe`) belum ada dan dikerjakan di sini. |
| AB-036 (dari AB-013) | Pasang `d.Auth.BasicAuth`. E-reader yang terus memakai password lama ikut mengunci login web dari IP yang sama. |
| AB-037 (dari AB-013) | Cek `Origin` belum ada, termasuk di login; sekarang hanya `SameSite=Lax` dan syarat `application/json`. Tebakan `current_password` lewat session curian belum dibatasi, dan kontraknya tidak punya 429. |
| AB-039 (dari AB-013) | Pastikan entri paling kanan `X-Forwarded-For` di Railway adalah IP klien. Bila itu alamat proxy, 5 login gagal mengunci semua user. |
| AB-037 (dari review AB-013) | Antrean hash password bisa dipenuhi dari banyak alamat IPv6 (300 koneksi yang berganti blok /64 menunda login lain 10 detik): batasi jumlah penunggu dan tolak cepat, atau catat sebagai risiko yang diterima. |
| AB-015 (dari AB-017) | Pakai `catalog.Books` dan `catalog.CoverURL` untuk kartu buku. `updated_at` wajib diperbarui setiap edit karena cursor relevansi bergantung padanya. `book_authors` tidak punya kolom urutan: hapus semua lalu insert sesuai urutan tampil. `cover_key` baru untuk tiap cover. |
| AB-020 (dari AB-017) | `catalog.ServeBooks(w, r, d, shelfID)` sudah melayani `listShelfBooks`; periksa hak akses shelf sebelum memanggilnya. |
| AB-036 (dari AB-017) | `catalog.List` bisa dipakai untuk feed OPDS. |
| AB-025 (dari AB-017) | Beri debounce pada pencarian. Bila menerima 400 karena cursor, mulai lagi dari halaman pertama. |
| AB-039 (dari AB-017) | `mmap_size` 64 MB pada koneksi baca mempercepat pencarian paralel, tetapi menaikkan RSS sekitar 30 MB (halaman file). Periksa cara Railway menghitung memori itu, lalu ukur p95 dan putuskan. |
| AB-031 (dari AB-019) | `client_updated_at` berpresisi detik dan harus lebih baru agar tersimpan: kirim `max(sekarang, terakhir + 1 detik)`, supaya ganti halaman lalu langsung menutup tab tidak hilang. Di dev, buka aplikasi lewat alamat yang sama dengan `APP_BASE_URL`; bila tidak, beacon ditolak 403. Uji `sendBeacon` di Safari iPhone. |
| AB-037 (dari AB-019) | Jangan memakai `Referrer-Policy: no-referrer` tanpa menguji beacon progres: header `Origin` bisa menjadi `null` dan ditolak 403. |
| AB-014, AB-015, AB-020, AB-021 (dari AB-013) | `httpx.DecodeJSON` menolak `null`, field ganda, dan nama field beda huruf di tingkat atas. Untuk field yang boleh `null`, pakai tipe dengan `UnmarshalJSON`. Di objek bersarang, keduanya masih diterima. |
| AB-031 (dari AB-024) | `sendBeacon` tidak lewat client `api`: panggil `confirmSession` lebih dulu supaya progres tidak tersimpan ke akun lain setelah pergantian akun. |
| AB-033 (dari AB-032) | Pakai `useTextSelection`, `HighlightLayer`, `SelectionBar`, `onPageTap`, dan `highlightAt`; contohnya di `annotations/demo/HighlightDemo.tsx`. Satu seleksi lintas halaman berarti beberapa `createHighlight` (maks. 5): tentukan perilaku bila sebagian gagal. Menandai teks yang sama dua kali membuat dua highlight. |
| AB-038 (dari AB-032) | Skrip ukur posisi highlight dan seleksi (`t2`, `t4`, `t5`, `t7`) hanya ada di scratchpad sesi: minta agent FE-2 memasukkannya ke `e2e/` sebelum sesi berakhir. |
| AB-039 (dari AB-012) | Staging wajib punya `LITESTREAM_BUCKET` sendiri. Uji restore di R2 asli dan catat lamanya. Cek jatah request R2: Litestream mengirim ±6 request per menit saat idle. Pertimbangkan `heartbeat-url` Litestream untuk alarm backup. Berkas PDF dan cover tidak punya backup: putuskan bersama pemilik. |
| AB-025 (dari AB-012, AB-017) | Test web yang menunggu elemen (`routes.test.tsx`, `components.test.tsx`, `PdfReader.test.tsx`) gagal saat mesin sibuk (load ±26) karena batas tunggu bawaan 1 dan 5 detik; semuanya lulus saat diulang. Atur batas tunggu global yang wajar dan cari test yang memang lambat. |
| AB-033 (dari review AB-032) | Umumkan munculnya tombol **Tandai** ke pembaca layar (live region) dan jaga fokus agar tidak jatuh ke `body` setelah ditekan. Panggil `clear()` hanya bila `take()` menghasilkan draft, supaya seleksi tidak hilang tanpa pesan. |
| AB-025 (dari review AB-017) | Hasil relevansi bisa memuat buku yang sama di dua halaman bila buku lain ditambah di antaranya: buang id kembar di UI. |
| AB-039 (dari review AB-017) | Pencarian 8 huruf tunggal masih p95 107–241 ms di mesin sibuk: ukur ulang bersama `mmap_size`. |
| Kontrak (dari review AB-017) | Belum tercantum: 400 pada `continue-reading`, dan urutan judul yang mengabaikan huruf besar/kecil hanya untuk ASCII. Masukkan ke PR kontrak berikutnya setelah disetujui pemilik. |
| AB-037 (dari AB-020) | Cek `Origin` wajib mencakup endpoint tanpa body, seperti `POST` dan `DELETE` buku di rak: syarat `application/json` tidak melindunginya. |
| AB-015 (dari AB-020) | Indeks `shelf_books(book_id)` sudah dibuat di migrasi `0200`: jangan dibuat lagi. |
| AB-016 (dari AB-015) | Job pembersihan memanggil `book.Purge(ctx, deps)`, juga saat server start: sekarang objek yang gagal dihapus hanya dicoba lagi pada hapus buku atau ganti cover berikutnya. Pakai ulang `book.DeleteLater` dan `book.CheckCover`. Tambahkan `TestHostileJSON` (`./internal/enrich`) ke langkah CI tanpa `-race`, mengikuti bentuk langkah itu dari AB-012. |
| Kontrak (dari AB-015, review AB-020) | Selesai (PR #29, disetujui pemilik 2026-12-23): arti `query` pada respons `enrichBook`, 415 cover untuk JPEG rusak atau lebih dari 1,5 juta piksel, dan 422 bila `series_index` diisi tanpa seri. Juga 413 dan 415 pada endpoint shelves dan annotations. |
| AB-014, AB-015 (dari AB-020) | Aturan teks satu baris (NFC, tanpa karakter kontrol, tidak boleh hanya karakter tak terlihat) kini ada di `shelf` dan `book` dengan sedikit beda: `cleanLine` di AB-015 masih menerima nama yang hanya berisi zero-width. Satukan di package kecil bersama setelah AB-014, 015, dan 020 masuk `master`. Tangani juga `\u3164`, `\u2800`, nama berakhiran zero-width, dan `\u202e`, yang masih diterima `shelf`. **Selesai di PR #35.** |
| AB-039 (dari review AB-012) | Atur draining time Railway minimal 30 detik: stop terukur 21,4 detik saat bucket tidak terjangkau. Jangan pasang lifecycle rule R2 pada bucket backup; file yang hilang membuat backup tidak bisa dipulihkan. |
| Kontrak (dari review AB-015) | Selesai (PR #29, disetujui pemilik 2026-12-23): `replaceBookCover` belum mencantumkan 400, `updateBook` belum mencantumkan 413/415, 422 `enrichBook` juga bisa `validation_failed`, dan `docs/api-conventions.md` §3 menyebut 415 hanya untuk Content-Type. AB-028 perlu tahu nomor seri wajib disertai seri. |
| **Syarat sebelum deploy AB-039** (dari review AB-013) | Batas tebakan password lama di `changeMyPassword` (429) sudah ada (PR #29, D35). Putuskan juga batas jumlah login yang mengantre: dari banyak IP, login lain bisa menunggu ±16 detik. Cek di staging bahwa entri paling kanan `X-Forwarded-For` benar IP klien. |
| AB-022 (dari review AB-013) | Rapikan komentar "Wrong passwords are not counted" di `ChangePassword`, dan tulis di doc comment `httpx.DecodeJSON` bahwa `null` untuk `time.Time` biasa lolos (pakai `*time.Time`). |
| AB-026, semua halaman buku (dari AB-025) | Pakai `BookCover` dan `BackLink`, dengan `state={fromApp}` pada tautan ke halaman yang punya `BackLink`. Tautkan penulis, tag, dan seri ke `/?author=`, `/?tag=`, `/?series=`. Data contoh: `/?mock_books=biasa\|kosong\|satu\|banyak\|gagal`. |
| AB-031 (dari AB-025) | Invalidate `['books']` setelah progres tersinkron. `sendBeacon` harus memanggil `confirmSession` sendiri. |
| AB-027 (dari AB-016) | `completeUpload` memproses satu file pada satu waktu (maksimal 10 menit per file): beri timeout klien yang longgar. 409 `upload_incomplete` → panggil `completeUpload` lagi. Bila koneksi putus setelah buku tersimpan, `completeUpload` ulang menjawab 404; mengunggah ulang aman dan menghasilkan `skipped_duplicate`. |
| AB-037 (dari AB-016) | `rateLimiter` di `internal/book/ratelimit.go` bisa dipindah ke package bersama untuk import anotasi. |
| AB-039 (dari AB-016) | Container butuh ruang `/tmp` sebesar `MAX_UPLOAD_MB`. Atur CORS bucket R2 dan uji upload dari browser. Memori untuk PDF di atas ±10.000 halaman bisa melewati 80 MB. |
| Kontrak (dari AB-016) | Selesai (PR #29, disetujui pemilik 2026-12-23): arti `CoverStatus.invalid`, 409 `upload_incomplete` bila PDF diunggah ulang saat diproses, dan `pdf_too_complex` setelah 3 kali gagal karena batas waktu atau memori. |
| AB-022 (dari AB-021) | Moderasi admin belum ada: titik ubahnya `requireOwner` dan `ownHighlight`/`ownNote`. Query di `model.go` sudah membawa `UserID` dan visibilitas efektif. |
| AB-023 (dari AB-021) | `insertHighlight` dan `insertNote` bisa dipakai di `db.Savepoint` per item; pemanggil memeriksa buku, halaman, dan note ganda. Ukur kebutuhan indeks `user_id` untuk pencarian lintas buku. |
| OPS (dari AB-021) | Tambahkan `TestLoadIsFast` ke langkah CI tanpa `-race`: batas 100 ms untuk 1.000 anotasi sekarang tidak diperiksa di CI. **Selesai di PR #35.** |
| AB-039 (dari review AB-016) | Pastikan Railway tidak menjalankan dua instance bersamaan saat redeploy, dan staging memakai `R2_BUCKET` sendiri. Uji `x-amz-copy-source-if-match` dan lama `Copy` file 500 MB di R2 asli. |
| AB-036 (dari AB-018) | Pakai `cover_url` lengkap dengan `v`; tanpa itu sampul tidak di-cache. |
| AB-039 (dari AB-016) | Bila server mati di antara penyimpanan dan commit, objek di `books/` atau `covers/` tertinggal. Cari manual dengan membandingkannya dengan DB; jangan dibuat otomatis, karena setelah restore bisa menghapus berkas yang masih dibutuhkan. |
| Kontrak (dari AB-018) | Selesai (PR #29, disetujui pemilik 2026-12-23): sampul hanya boleh di-cache bila `v` cocok dengan sampul saat ini, dan `filename*` pada unduhan berjudul non-ASCII. |
| AB-034 (dari AB-022) | Layer publik tidak punya paginasi dan memakai `no-store`: ambil ulang saat layer dinyalakan, supaya anotasi yang ditarik ikut hilang. |
| AB-037 (dari AB-022) | Penghapusan oleh admin sudah dicatat sebagai baris log `msg=audit` (tanpa tabel): pakai bentuk yang sama untuk aksi admin lain. |
| Kontrak (dari review AB-017) | Belum diputuskan pemilik: urutan judul mengabaikan huruf besar/kecil hanya untuk ASCII. |
| AB-022, AB-037 (dari review AB-022) | Baca ulang role admin di dalam transaksi hapus anotasi, seperti di AB-014. Daftar anotasi publik tidak dibatasi: 2.000 catatan terpanjang mengalokasikan ±109 MB. |
| AB-032 (dari review) | Baris padat simbol atau huruf miring lebih sering kembali ke posisi text layer (`engine/measure.ts:94-99`); rentang tengah baris di `engine/ink.ts:44` terbalik untuk halaman yang diputar; aturan penolakan baris belum punya unit test. |
| AB-025, AB-026 (dari AB-031) | Setelah reader ditutup, semua query berawalan `['books']` di-invalidate; `['books', id]` harus berisi hasil `getBook`. |
| AB-031 (dari AB-026) | Tombol kembali di reader memakai pola `BackLink`, supaya filter katalog tidak hilang. |
| AB-028 (dari AB-026) | Dialog hapus buku sudah dibuat di AB-026: jangan dibuat lagi. |
| AB-038 (dari AB-031, AB-018) | Pasang Playwright sebagai dependensi dan jalankan `e2e/reader/` di CI dengan route berkas asli. Untuk uji unduhan, set `LC_ALL=C.UTF-8`: tanpa itu Chromium di Linux menamai berkas non-ASCII `download`. |
| UI admin (dari AB-014) | Setelah admin me-reset kata sandinya sendiri, permintaan berikutnya 401: arahkan ke login. |
| AB-037 (dari review AB-014) | Permintaan admin yang sudah antre tetap berjalan setelah sesinya dicabut: periksa juga sesi di dalam transaksi tulis. Uji hapus user bersamaan dengan `completeUpload`. |
| Aturan teks satu baris (dari review AB-014) | Saat disatukan, tolak juga `\u2028` dan `\u2029`. **Selesai di PR #35.** |
| AB-028, AB-030, AB-035 (dari review AB-026) | Halaman detail buku belum punya: Edit (AB-028, masuk ke menu admin yang kini hanya berisi hapus), simpan ke rak (AB-030, `my_shelf_ids` sudah tersedia dari server), dan export/import anotasi (AB-035). |
| AB-027, AB-028 (dari uji Open Library) | Banyak buku Indonesia tidak punya deskripsi atau bahasa: form edit harus menerima nilai kosong. Hasil Fetch Info bisa memuat buku lain berjudul sama, jadi tampilkan nama penulis dan tahun dengan jelas sebelum admin memilih. |
| AB-039 (dari uji Open Library) | Ulangi uji Fetch Info di staging, termasuk Sapiens dan Atomic Habits dengan judul lengkap. Di sesi pengembangan koneksi ke Open Library kadang putus setelah ±4,7 detik, juga dengan curl, jadi bukan dari kode server; sumbernya (proxy sesi atau jalur sesudahnya) belum diketahui. |
| CI (untuk OPS) | GitHub Actions berhenti sejak 2026-12-23 03:29 UTC karena tagihan atau batas pengeluaran akun. Setelah aktif lagi: jalankan ulang CI PR #27, dan hemat menit dengan tidak menjalankan CI di `master` untuk commit yang hanya mengubah `docs/`. |
| Kontrak (dari AB-023) | Disetujui pemilik 2026-12-23, ditulis di PR #34: `ImportReport.items` dibatasi 1.000 item gagal dan 20.000 item lain; `searchAnnotations` menyebut "relevansi" sebagai ganti "`bm25` rank", dan `q` yang hanya berisi tanda baca memberi hasil kosong. |
| AB-035 (dari AB-023) | Tampilkan jumlah dari `summary`, bukan panjang `items`. Beri peringatan bila berkas export lebih dari 5 MB, karena tidak bisa di-import kembali. |
| AB-037 (dari AB-023) | Cek `Origin` harus mencakup import: `text/plain` bisa dikirim lintas situs tanpa preflight, dan sekarang hanya `SameSite=Lax` yang melindunginya. |
| AB-039 (dari AB-023) | Import terburuk (5 MB berisi catatan sangat pendek) menahan tulisan lain ±4 detik di mesin pengembangan: ukur lagi di Railway. |
| Penyatuan kode (dari AB-023) | `rateLimiter` di `internal/annotation` adalah salinan dari `internal/book`, dan `matchQuery` salinan dari `internal/catalog`. |
| Kontrak (dari PR #35) | Disetujui pemilik 2026-12-23, ditulis di PR #34: `users.yaml` menyebut email disimpan dalam huruf kecil; tambahkan bahwa bentuk Unicode-nya juga disamakan (NFC). |
| AB-023 (dari PR #35) | Saat digabung dengan PR #35, bentrokan di `internal/user/handlers.go` diselesaikan dengan versi PR #35. |
| AB-028 (dari AB-027) | Buku yang diunggah tanpa sampul perlu fitur ganti sampul; `renderCover` di `web/src/features/admin/upload/cover.ts` bisa dipakai ulang. Kerangka aplikasi sudah 185,2 KB dari batas 200 KB: muat dialog berat belakangan. |
| AB-039 (dari AB-027) | Beri batas waktu proxy yang longgar untuk `completeUpload`; bila terputus, buku yang baru tersimpan bisa tampil sebagai "Sudah ada". Uji CORS PUT ke R2 asli. |
| AB-034 (dari AB-033) | `HighlightLayer` dan `AnnotationCard` bisa dipakai ulang untuk anotasi publik. |
| AB-038 (dari AB-033) | `e2e/reader/annotations.mjs` butuh buku minimal 10 halaman berteks dan dua akun tanpa anotasi di buku itu; lihat `e2e/reader/README.md`. |
| Pemilik (dari AB-033) | Bila dua perangkat mengubah catatan yang sama, yang terakhir disimpan menang; API tidak punya pengecekan versi. |
| AB-023 (dari review) | Waktu pencarian anotasi ikut jumlah kecocokan di seluruh pustaka. Pertimbangkan batas anotasi baru per import (keputusan pemilik). |
| AB-035 (dari review AB-023) | Tampilkan "dan N lainnya" bila `summary.total` lebih besar dari jumlah `items`. |
| Gate 2 (keputusan pemilik 2026-12-23) | Berhenti setelah Wave 2. Pemilik mencoba deploy ke Railway dengan R2 dan Google Books sebelum Wave 3 dimulai. |
| AB-035, AB-038 (dari AB-034) | `AnnotationRows.tsx` bisa dipakai ulang di AB-035. `e2e/reader/public-layer.mjs` butuh satu akun admin dan satu akun biasa; lihat `e2e/reader/README.md`. |
| AB-039 (dari panduan deploy) | IP klien di Railway belum terbukti: wajib lulus "Uji kunci login" di panduan. Branch `google-books-country` (`country=ID`) menunggu bukti dari uji key pemilik sebelum di-merge. Auto deploy dari `master`, bukan `main`. |
| AB-037, AB-038 (dari review AB-034) | 5.000 anotasi publik di satu buku (±300 di satu halaman, 2,4 MB): menyalakan lapisan 0,7 detik di desktop dan 8,4 detik di ponsel yang diperlambat 4x. Pertimbangkan paginasi per halaman bila pemakaian mendekati itu. |
| AB-033, AB-037 (dari review AB-033) | Sisa risiko yang sangat jarang: permintaan "jadikan publik" yang baru sampai di server lebih dari ±4 detik setelah pengecekan ulang membuat UI menulis "Privat" sampai data dimuat lagi. |
| AB-037 (dari AB-028) | CSP perlu `img-src blob:` untuk pratinjau sampul yang baru dipilih. |
| AB-038 (dari AB-028) | Buku yang dibuka dari daftar unggahan menampilkan "‹ Katalog", padahal kembali ke halaman unggah. Toast "Progres belum tersimpan" (`features/book/queries.ts`) dan "Belum keluar" (`use-logout.ts`) belum mengabaikan `session_changed`. |
| AB-038 (dari review AB-034) | Highlight di halaman tanpa teks (hanya mungkin lewat import) tidak digambar; yang tampil hanya pesan "Tanpa teks, tidak bisa di-highlight". Pertimbangkan tetap menggambar kotaknya. |
| AB-035 (perubahan 2026-12-24, permintaan pemilik) | `/annotations` kini ringkasan per buku (`GET /api/annotations/books`), `/annotations/:bookId` detailnya. Pemilih buku dihapus; export hanya dari halaman satu buku. |
| AB-038 (dari review AB-035) | Kembali dari reader memuat ulang semua halaman hasil yang sudah terbuka (15 permintaan untuk 750 baris). Judul tanpa huruf Latin atau angka diekspor sebagai `anotasi.md`, jadi beberapa buku bisa bernama file sama. |
| AB-038 (dari AB-028) | Keluar akun dari halaman unggah kemungkinan belum bertanya bila ada isian yang belum disimpan (belum diuji). `guardLogout` dari `lib/logout-guard.ts` bisa dipakai di sana. Nomor seri yang sah di server tetapi di luar format formulir (mis. `1234567.12345`) menghalangi simpan walau tidak disentuh. |
| AB-038 (dugaan dari review AB-035) | Bila perangkat lain membaca lebih jauh selagi tautan anotasi terbuka, tab itu tidak memberi tahu. "Kembali ke hlm. N" lalu menyimpan posisi yang lebih lama. |
| AB-038 (dari AB-031) | Di sinyal lemah, halaman yang gagal dimuat tidak dicoba lagi sendiri bila browser tidak mengirim event `online` atau koneksi masih gagal beberapa detik sesudahnya. Peringatan dan tombol "Muat ulang" tetap tampil dan berfungsi. Coba lagi berkala dan saat tab ditampilkan selama masih ada bagian yang gagal. |
| AB-039 (dari #44) | Hashing berkas SPA saat mulai menaikkan memori idle server ±10 MB (±30 MB). Litestream ±49 MB, jadi target idle 20–60 MB perlu diukur ulang di Railway. |
| AB-038 (dari review #42) | Menu yang dimuat belakangan: pesan "Menu gagal dimuat" masih muncul walau menunya sudah dibatalkan; tanda memuat tertinggal bila halaman digulir dan bergeser 8 px di 390 px untuk ShelfMenu dan OwnerMenu; pesannya perlu "atau muat ulang halaman ini"; abaikan `event.repeat` pada Enter; `ui/dropdown-menu` jangan diimpor langsung dari halaman (belum ada aturan lint). |
| AB-038 (dari uji menyeluruh Wave 2) | (1) `internal/catalog/catalog.go`: permintaan yang dibatalkan browser tercatat sebagai error 500; pakai `httpx.WriteInternalError` (499, INFO). (2) `SidebarShelves.tsx`: `/api/shelves` diminta sebelum status masuk diketahui, jadi ada 401 tambahan. (3) Label tombol kembali tidak cocok bila buku atau reader dibuka dari Anotasi (tertulis "Katalog" atau "Kembali ke detail buku", padahal kembali ke Anotasi): pakai `openedFrom('/annotations')`; periksa juga tautan di halaman Unggah. |
| Izin unduhan & halaman Koleksi (permintaan pemilik 2026-12-24, D40) | Selesai, di luar tiket Wave 3. Unduhan mati untuk semua buku sampai admin mengizinkannya; `/admin/books` mengatur izin dan menghapus banyak buku sekaligus (maks. 1000 per tindakan). Bila berkas di R2 belum habis terhapus dalam 5 detik, sisanya dihapus oleh pembersihan tiap jam. |
| AB-038 (hasil 2026-12-24) | Catatan AB-038 di atas sudah dikerjakan, kecuali yang di baris berikut. Tes kontrak (`e2e/tests/contract.spec.ts`) memeriksa setiap operasi API; operasi baru gagal sampai punya entri di `CASES`. `THIRD_PARTY_NOTICES.txt` dibuat saat build. |
| Sisa AB-038 | (1) Uji di Safari/iOS, Android asli, dan Firefox. (2) `touchmove` non-passive dibiarkan: ukur dulu di HP Android lambat. (3) Kembali dari reader masih memuat ulang semua hasil anotasi; perbaikannya butuh reader menandai hasil itu usang setelah tiap perubahan. (4) "Belum keluar" sengaja tetap tampil pada `session_changed`. (5) `completeUpload` menjawab 415 yang tidak ada di kontrak: menunggu keputusan pemilik; setelah ditambahkan, hapus entrinya di `KNOWN`. (6) Sebagian uji manual di `e2e/reader/*.mjs` belum dipindahkan. |
| AB-040 (dari AB-049) | Sebelum mengundang pengguna lain: tulisan "Hanya Anda yang melihat" (rak), "Hanya Anda yang bisa membacanya" (catatan), dan "Hanya Anda yang bisa melihat anotasi hasil import" tidak benar lagi, karena admin bisa melihat isi privat (D43). Pemilik memilih membiarkannya selama penggunanya hanya ia sendiri (2026-12-26). |
| Belum ada tiket (dari review PR #71, rak "Buku Saya") | (1) `web/src/features/shelves/MyBooksPage.tsx:93`: setelah buku dihapus, fokus pindah ke isi halaman walau pengguna sudah mengetik di kolom cari, jadi hurufnya hilang; pindahkan hanya bila fokusnya memang hilang. (2) `web/src/features/shelves/ShelvesPage.tsx:40`: bila pemeriksaan rak "Buku Saya" gagal, rak lain yang sudah dimuat ikut tidak tampil; tampilkan rak lain dan satu baris "Buku Saya gagal dimuat" dengan "Coba lagi". |
| Belum ada tiket (dari review PR #72) | (1) **Catatan hilang:** permintaan highlight tertahan, highlightnya dihapus di ponsel, lalu permintaannya baru sampai dan pengguna memberinya catatan; penarikan yang tertunda menghapus highlight beserta catatannya tanpa pesan (`devices.test.ts`, seed `TYPING` 53528, 44 langkah; sudah ada sebelum AB-068). (2) "Urungkan" tidak mengembalikan catatan bila masih ada teks yang sedang diketik untuk highlight yang sama dan server sudah menghapus catatannya (juga lama). (3) Batasan AB-068: teks buangan yang sudah digabung dengan teks perangkat lain tidak ditarik, supaya teks perangkat lain itu tidak hilang. |
| Belum ada tiket (dari review ketiga PR #72) | Teks laptop tertimpa bila Simpan ditekan dua kali: "menunggu" disimpan offline di ponsel, laptop menulis teks lain, Simpan "baru" di ponsel gagal, lalu Simpan "baru" lagi; server hanya berisi "baru". Penggabungan pertama menjadikan teks laptop `base`, sedangkan formulir masih mengirim "baru". Sudah ada sebelum AB-068. |
| Belum ada tiket (sisa AB-068) | (1) Tab kedua yang gagal membaca ulang masih bisa mengirim kembali teks basi dan menimpa teks laptop (seed dua tab 20386; sudah ada sebelum AB-068). (2) Publik/Privat yang diubah di dua perangkat selagi salah satunya offline bisa berakhir publik: urutannya tidak bisa diketahui dari data server. (3) `dropDraft`: penundaan penarikan sampai jawaban datang (`saves.length === 0`) belum dijaga test. (4) `devices.test.ts` kini berjalan ±140 detik. |
| Belum ada tiket (dari review keempat PR #72) | (1) Simpan "satu" antre di belakang permintaan lain, lalu offline dan Simpan "dua": giliran "satu" menimpa "dua" dengan pesan "Catatan disimpan." (sudah ada sebelum AB-068). (2) Teks sendiri bisa tergabung dengan teks lama sendiri setelah jawaban hilang, dua kali gagal, simpan offline, dan aplikasi dibuka ulang (langka, juga lama). (3) Tab lain memuat ulang catatan setiap kali ketikan dibatalkan; tahan dulu supaya tidak satu permintaan per pembatalan. |
| Belum ada tiket (dari AB-072) | Di Katalog tampilan Daftar pada ponsel dengan ukuran teks 150%, nama penulis buku privat hampir tidak punya tempat di samping label "Privat" (sudah begitu sebelumnya). Pada 320 px dengan teks 150%: tulisan "Lanjutkan" di Beranda terpotong kiri-kanan, label menu bawah saling menempel, dan judul di Katalog tampilan Daftar tinggal beberapa huruf untuk semua buku. Di Katalog tampilan Daftar pada 200% (320 dan 360 px) dan di desktop 1280 px pada 150–200%, kolom judulnya habis sama sekali. |
| Belum ada tiket (dari AB-074) | (1) "Muat ulang" di halaman "Server belum menjawab" bisa menunggu sampai 20 detik bila koneksi lama masih menggantung (Chromium mengunci cache untuk alamat yang sama). (2) Halaman bisa kembali sebentar ke versi lama bila tab dimuat ulang dari server selagi service worker lama masih bertugas lalu dimuat penuh lagi; batas "sekali per versi per 10 menit" menahannya di sana. Terlihat sekali di test. (3) `web/src/pwa/sw.js:261`: unit test belum menangkap bila filter `PREFIX` hilang atau urutan `keys()` dan `registration` ditukar. (4) `web/public/boot.js:23`: tombol layar pembuka juga membuang salinan yang belum lengkap bila koneksinya hanya lambat. (5) Berkas rusak yang sama di dua versi: "Muat ulang" perlu ditekan sekali lagi sesudah versi baru bertugas. |
| Belum ada tiket (dari AB-071) | (1) Saat server diam, layar pembuka menunggu pemeriksaan sesi 5 detik (sebelum AB-073 ditambah 4 detik di service worker). Usul: tanyakan sesi bersamaan dengan kode halaman. (2) `celebrations.spec.ts:49` (ponsel) membandingkan `outerHTML` seluruh reader; sekali gagal karena `aria-busy` halaman 6 selesai digambar di antaranya. |
| Belum ada tiket (dari AB-066) | (1) Satu kali di satu core, pemasangan service worker berhenti di 229 berkas selama 20 detik (`stored()` di `offline.spec.ts`); tidak terulang dalam 180 percobaan, sebabnya belum diketahui. (2) Permintaan di `web/src/features/annotations` belum punya batas waktu sendiri. (3) Dua test `offline.spec.ts` ("everything that was changed offline…", "a highlight that arrives only after…") juga memasang `route` tepat sebelum online; belum pernah terlihat gagal karenanya. |
| Belum ada tiket (dari AB-067) | (1) `OwnerActions` (halaman Rak) dan `AnnotationGroup` (hasil cari Anotasi) bukan dialog, tetapi kegagalan memuatnya masih mengganti halaman. (2) pdf.js tidak lewat pemuat baru, jadi "Coba lagi" di reader kemungkinan tetap gagal di Chromium bila berkasnya gagal sekali. (3) Bila `LogoutQuestion` hilang sesudah deploy, pesannya "Keluar butuh internet", padahal bukan itu sebabnya. (4) `home.spec.ts` "offers somebody new a book to start with" mungkin menekan buku milik test lain yang sedang dihapus (dugaan dari AB-064). |
| Belum ada tiket (dari AB-065) | (1) Saat perangkat **online** tanpa perubahan yang menunggu, mengubah label atau menghapus bookmark langsung dikirim tanpa membandingkan label di server; bila perangkat lain baru menggantinya dan layar belum dimuat ulang, label itu masih tertimpa. (2) Di ponsel, bilah pesan selain pesan bookmark masih bisa tertutup panel Anotasi. (3) **Privasi**, juga ada di `master` sebelum AB-065: di uji acak dua tab, seed `ends with what it showed (11000001)`, catatan yang dijadikan privat saat offline tetap publik di server sesudah laptop menjadikannya publik dan satu simpanan sebelumnya gagal lalu dihapus. (4) Pesan "dari perangkat lain" masih mungkin keliru di dua celah sempit (dari membaca kode): tab kedua putus sebelum memuat ulang, dan aplikasi ditutup ±0,5 detik sesudah label tersimpan lalu dibuka offline. (5) Kelas yang sama dengan (3): seed `ends with what it showed (21000160)` dan `(31000142)`. Alarm palsu di model uji: `[22000026,44,20]`. (6) Label yang gagal terkirim sesudah bookmark barunya tersimpan menunggu tanpa pesan bila koneksinya putus (sama seperti `master`; bila server menjawab galat, pesannya muncul). |
| AB-065 dan calon tiket (dari pengerjaan AB-068) | Kegagalan uji acak anotasi yang juga terjadi tanpa perubahan AB-068 (`devices.test.ts`): (1) label bookmark laptop tertimpa saat ponsel offline walau laptop tidak menghapus apa pun: seed `[303189,44,14]`, `[104380,16,14]`. (2) Highlight publik dari laptop menjadi privat setelah ponsel offline memprivatkan highlight miliknya untuk kata yang sama: seed `[30434,16,14]`, belum diselidiki. (3) Alarm palsu di model uji: `[42117,44,20]`, `[302050,16,20]`. |
| AB-040 (dari review PR #70) | Keterangan tentang siapa yang melihat nama tampilan belum menyebut buku yang diunggah (D56) dan ulasan: `web/src/features/auth/ProfilePage.tsx:52`, `web/src/features/auth/InvitePage.tsx:178`, uraian `DisplayName` di `api/components/schemas/users.yaml`, dan `docs/prd.md:56`. |
| AB-040 (dari review AB-049) | (1) Halaman aktivitas pengguna: 403 (peran admin diturunkan) dan 404 (user dihapus) saat halaman terbuka baru dikenali setelah jendela difokuskan lagi; pada 403 invalidasi `currentUserQuery`, pada 404 muat ulang `userQuery(id)`. (2) `PageHeader`: nama 50 karakter tanpa spasi menggeser halaman rak 17 px di 390 px, juga di `/shelves/:id`; tambahkan `wrap-anywhere` pada deskripsi. (3) Email yang terpotong di daftar pengguna tidak punya `title`. (4) Bundel awal terbesar 199,0 dari 200 KB: tiket berikutnya yang menyentuh halaman Koleksi perlu merampingkannya dulu. |
| AB-040 (dari review AB-050) | (1) Tab yang tetap terbuka selama deploy v2, rollback ke v1, lalu v2 lagi tidak pindah otomatis (`web/src/pwa/updates.ts`): jatah muat ulang per versi tidak pernah habis masa berlakunya. Beri masa berlaku, mis. 10 menit. Membuka ulang aplikasi menyembuhkannya. (2) Keluar akun membuang draf ulasan yang belum dikirim tanpa bertanya; pertimbangkan bertanya dulu. (3) `deploy/r2-cors.json` hanya mengizinkan domain produksi: di staging, reader dan unduhan butuh aturan tambahan. |
| AB-040 (dari review AB-051) | Posisi baca (`web/src/features/reader/progress/deliver.ts`): (1) jam perangkat yang maju lebih dari semenit dan buku dibuka offline bisa membuat posisi perangkat lain tertimpa; (2) di jaringan lambat, halaman terakhir yang dibalik tepat sebelum tab ditutup baru terkirim saat aplikasi dibuka lagi: catat di `web/README.md`; (3) posisi perangkat lain yang tiba di antara GET dan PUT, atau kurang dari 10 detik setelah jawaban terakhir, masih bisa tertimpa: menutupnya butuh PUT bersyarat (`contract-change`). |
| Semua tiket web (dari AB-051) | Sisa ruang bundel awal hanya ±1 KB dari batas 200 KB: fitur baru wajib dimuat malas. Batas Safari yang nyata sekitar 17.0 (`URL.canParse` di `web/src/app/session.ts`). |
| AB-040 (dari AB-050, AB-051) | Uji pemilik di iPhone belum dilakukan saat merge, padahal termasuk DoD AB-051: dua buku dibaca bergantian dalam mode pesawat, simpan buku besar sambil layar terkunci, tulisan offline sampai tepat sekali, dan peringatan saat keluar akun. Lakukan di Railway dengan R2 asli. |
| Belum ada tiket (dari review AB-057) | (1) `internal/book/reread.go`: disk penuh atau gagal tulis database dihitung sebagai kegagalan buku; daftar ulang ada di runbook §10. (2) `changesOf` di `web/src/features/book/edit/book-form.ts` hanya mengirim kolom yang berubah: mengganti seri di formulir yang dibuka sebelum nomornya terisi membuat nomor lama menempel ke seri baru. (3) `internal/enrich` mempertahankan wilayah bahasa (`pt-BR`), `pdfmeta` membuangnya (`pt`), jadi filter bahasa bisa memuat keduanya. |
| AB-058 (dari review PR #53) | (1) `web/src/features/catalog/use-catalog-params.ts:15`: dua perubahan yang hampir bersamaan saling menimpa, mis. mengetik di kolom cari lalu ±300 ms kemudian memilih atau melepas seri; salah satunya hilang. Pakai parameter terbaru, bukan dari render terakhir, dan uji. (2) `catalog-params.ts:61`: `sort=relevance` tertinggal di URL setelah pencarian dihapus (kosmetik). |
| AB-059 (dari review PR #58) | (1) `web/src/lib/class-groups.test.ts:22`: kelas yang ditulis sebagai kunci objek tanpa kutip, mis. `cn({ italic: a })`, tidak terbaca test; kumpulkan juga nama propertinya. (2) Test itu 3–7 detik dan tumbuh kuadratik, 26 detik di mesin sibuk (batas 30); kurangi pasangannya. (3) Halaman Beranda perlu kelompok kelas untuk `snap-x`, `snap-start`, `scroll-px-4`, `stroke-track`, dan `stroke-primary`. |
| AB-060 (dari review PR #62) | (1) **Wajib di PR pencatatan di aplikasi:** posisi lama disalin ke `book_reads` hanya sekali, saat migrasi 0108 di-deploy. Bacaan antara deploy itu dan rilis aplikasinya tidak terhitung untuk "Buku pertama" dan "Satu seri tamat". Tambahkan migrasi data yang mengulang penyalinan: `pages_before` diambil yang terbesar, `finished_day` diisi hanya bila masih kosong. (2) Syarat 50% hanya menghitung halaman ≤ `page_count`. (3) Buku privat dijawab puluhan mikrodetik lebih lambat daripada id yang tidak ada (`access.Visible`), sudah ada sejak AB-055; bila dikerjakan, periksa langsung di baris bukunya. |
| AB-060 (dari review PR #63, untuk PR klien) | (1) Kirim tanda perayaan target dan perayaan buku terpisah: `PATCH /api/achievements` menyimpan semua atau tidak sama sekali, dan tanda target yang lebih tua dari 90 hari ditolak `422`; buang tanda itu. (2) `finished` hanya memuat satu buku; panggil `GET` lagi setelah `PATCH` untuk yang berikutnya. (3) Buku yang ditandai selesai lebih dari 7 hari setelah hari baca terakhirnya tidak dirayakan; ini sesuai rancangan. (4) Sisa bundel awal sekitar 2,8 KB, jadi muat kartunya bersama Beranda; menu bawah sudah 5. |
| AB-060 (batasan yang diketahui, PR #63) | (1) Tanggal "Buku pertama" atau "Satu seri tamat" bisa tercatat lebih akhir bila ada buku lain yang sudah memenuhi syarat tetapi belum ditandai (mis. sempat tersembunyi). Jarang, dan lencananya tetap didapat. Bila dikerjakan: jalankan `markFinishes` untuk semua buku sebelum salah satu dari keduanya ditambahkan. (2) Bila `GET /api/achievements` gagal menyimpan, buku yang baru selesai baru muncul pada permintaan berikutnya. (3) Kontrak dan `docs/api-conventions.md` perlu sama-sama menyebut `current` dan `target` untuk lencana seri; samakan di PR berikutnya yang menyentuh kontraknya. |
| AB-060 (dari review PR #64, **kerjakan di PR tampilan**) | (1) Kembalikan test "starts the wait when the books arrive, however slow they are" di `catalog.test.tsx` dengan `/api/series` yang ditahan; `useWaiting` di `CatalogPage.tsx` kini tidak dijaga test. (2) Setelah `sendQueued`, muat ulang juga data seri: jumlah selesai di "Seri buku" basi bila buku ditamatkan saat offline (`send.ts`). (3) Garis fokus sampul terpotong di atas pada baris yang bisa digeser (`SCROLLER`): tambah `-mt-2 pt-2`. (4) Sasaran sentuh judul di "Lanjutkan seri" 22 px dan judul buku utama 25 px, seharusnya 44 px. (5) Fokus hilang ke `body` setelah "Coba lagi" di `SectionFailed`. (6) Komentar usang di `send.ts` dan `useProgressSync.ts`. |
| AB-060 (dari review PR #66, untuk PR perayaan) | (1) Kartu di jendela lain turun ke 0 setelah kiriman berhasil, sampai jendelanya difokuskan: `confirmed` di `read-queue.ts` hanya ada di memori tab pengirim. (2) Bila koneksi putus antara `POST /api/reading` dan `GET /api/achievements`, lalu aplikasi dibuka offline, kartu dan runtutan menulis angka lama yang lebih kecil. (3) Batasan yang diketahui: selisih jam kini disimpan, jadi bila jam perangkat dibetulkan saat offline, halaman tercatat di tanggal yang salah sampai tersambung; tulis di rancangan §5.3. |
| AB-065, AB-068 (dari review PR #60) | Pertajam `web/src/features/annotations/data/devices.test.ts`: (1) buang pengurangan `- leaving` di pemeriksaan `owed`, karena membuatnya kosong bila hanya satu catatan tampil; (2) untuk bookmark yang terkena AB-065, ganti `theirs.delete(now.id)` dengan label kosong (juga untuk `isLate`), supaya keberadaannya tetap diperiksa. Versi ketat ini sudah lulus 2.200 seed. |
| AB-062 (dari review PR #67, belum dikerjakan) | (1) Mode offline tidak kembali selama tab dari sebelum `off` masih terbuka (sudah di runbook §9). Perbaikan yang mungkin: `sw_off.js` menjalankan `registration.update()` saat menerima pesan, dan batal mencabut bila ada worker baru. (2) `e2e/support/plain-browser.ts` hanya menangkap error yang tidak tertangkap; dengarkan juga CSP, `console.error`, dan jawaban 5xx seperti `watch()`. (3) `gone.ts`: umur 180 hari dihitung dengan jam perangkat sejak posisi dibuat; pakai `serverNow()` dan hitung sejak bukunya ditandai hilang. (4) `OfflineSectionFailure` di Profil diam bila yang ada hanya tulisan belum terkirim untuk buku yang sudah tidak ada. (5) Penutupan di fixture `device` (`pwa.spec.ts`) dan `finally` di `offline.spec.ts` bisa terlewat bila langkah sebelumnya gagal. |
| AB-062 (dari review AB-056) | (1) `web/src/features/offline/db.ts:84`: aplikasi yang beku tepat saat membaca daftar bisa menganggap pembacaan sehat gagal; hitung batasnya dalam langkah pendek. (2) `saver.ts:142,199` dan `library.ts:240`: simpan atau hapus yang sudah berhasil dilaporkan gagal bila daftarnya lambat dibaca ulang. (3) `leave.ts:49`: keluar akun tidak menyebut buku offline bila daftarnya gagal dibaca; pakai `savedIds`. (4) `db.ts:85`: kosongkan `opening` hanya bila masih milik koneksi itu. (5) Test untuk koneksi baru sesudah gagal dan sampul yang macet belum ada. (6) `updates.ts`: pakai pendaftaran dari `register()`, bukan `worker.ready`; dengan tab lain terbuka, `off` bisa meninggalkan pendaftaran tanpa cache. |
| AB-062 (dari review AB-055) | (1) `web/src/features/offline/sync.ts:55` dan `web/src/features/reader/progress/useProgressSync.ts:192`: posisi baca untuk buku yang dihapus permanen tidak pernah dilepas dan ditanyakan lagi setiap kali tersambung; lepas setelah beberapa bulan atau batasi pemeriksaannya. (2) Komentar `matches` di `internal/catalog/list.go`: sebutkan bahwa toleransi 1e-9 mengandalkan `maxTerms = 8`. |
| AB-037–AB-040 (2026-12-27) | Ditandai Done oleh pemilik. Yang belum ada buktinya di repo saat itu: nilai securityheaders.com, uji Safari/iOS, Android asli, dan Firefox, uji restore Litestream dan RAM idle di production, checklist UAT, changelog, dan tag `v1.0.0`. Catatan terbuka untuk tiket-tiket ini di tabel ini tetap berlaku dan perlu tiket baru bila dikerjakan. |
