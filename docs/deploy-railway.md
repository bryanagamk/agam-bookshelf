# Panduan deploy ke Railway

Untuk pemilik Agam Bookshelf yang baru pertama kali memakai Railway dan Cloudflare R2. Hasil akhirnya: aplikasi berjalan
di alamat HTTPS, PDF tersimpan di R2, dan database di-backup terus-menerus. Kerjakan berurutan dari atas.

**Yang perlu disiapkan:** akun GitHub yang memiliki repo ini, akun Cloudflare, akun Google, akun Railway, dan aplikasi
pengelola kata sandi (password manager) untuk mencatat nilai rahasia.

> **Aturan rahasia.** Key, secret, dan kata sandi hanya diisi di dasbor Railway dan dicatat di password manager. Jangan
> pernah menulisnya di repo, issue, chat, atau tangkapan layar. Bila terlanjur bocor, buat yang baru lalu hapus yang lama.

**Yang sudah dan belum dicek.** Nama variabel, port, path, dan pesan log dicocokkan dengan kode dan dicoba dengan image
production di Docker, dengan server S3 lokal sebagai pengganti R2. Belum ada yang dicoba di Railway, R2, atau Google yang
asli. Langkah di dasbor ditulis dari dokumentasi resmi: Cloudflare dari teks lengkapnya, Railway dan Google hanya dari
kutipan di hasil pencarian. Yang tidak ditemukan sumbernya ditandai **[belum dicek]**. Nama tombol bisa berubah; cari yang
artinya sama.

## 1. Cloudflare R2: tempat PDF dan backup

R2 menyimpan berkas dalam "bucket". Kita butuh dua: satu untuk PDF dan sampul, satu untuk backup database.

### 1.1 Buat dua bucket

1. Masuk ke [dasbor Cloudflare](https://dash.cloudflare.com), buka **R2 object storage**. Pertama kali, Cloudflare meminta
   R2 diaktifkan dulu; siapkan metode pembayaran. Ada jatah gratis, lihat [§8](#8-mundur-dan-biaya).
2. Buat bucket, misalnya `agam-bookshelf` (**bucket buku**). Nama hanya boleh huruf kecil, angka, dan tanda hubung.
3. Buat bucket kedua, misalnya `agam-bookshelf-db` (**bucket backup**).
4. Pakai kelas penyimpanan **Standard** untuk keduanya, dan **jangan** aktifkan akses publik. Bucket baru memang tidak
   publik. Bucket backup berisi email dan hash kata sandi semua pengguna.

Satu bucket backup hanya untuk satu server. Bila nanti ada server percobaan kedua, buatkan dua bucket baru lagi.

### 1.2 Buat token dengan hak seperlunya

1. Di halaman **R2 object storage**, bagian **Account Details**, pilih **Manage** di sebelah **API Tokens**.
2. Pilih **Create Account API token**.
3. **Permissions**: **Object Read & Write**. Jangan pilih yang berawalan "Admin".
4. Batasi token ke **dua bucket di atas saja**, bukan semua bucket.
5. Buat token, lalu catat di password manager:
   - **Access Key ID**
   - **Secret Access Key** (hanya ditampilkan sekali)
   - alamat endpoint: `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`

Aplikasi dan backup memakai token yang sama, jadi satu token cukup.

Bila bucket dibuat dengan yurisdiksi Uni Eropa, endpoint-nya `https://<ACCOUNT_ID>.eu.r2.cloudflarestorage.com`.
Endpoint selalu **tanpa** nama bucket di belakangnya.

### 1.3 CORS di bucket buku

Browser mengunggah dan membaca PDF langsung ke R2. Tanpa aturan CORS, R2 menolaknya. Alamat aplikasi baru ada di
[§3.3](#33-alamat-domain), jadi kembali ke sini setelah langkah itu.

1. Buka **bucket buku** → **Settings** → **CORS Policy** → **Add CORS policy** → tab **JSON**.
2. Tempel ini, dan ganti alamatnya dengan alamat aplikasimu: pakai `https://`, **tanpa** garis miring di akhir.

   ```json
   [
     {
       "AllowedOrigins": ["https://agam-bookshelf-contoh.up.railway.app", "https://book.agamtech.id"],
       "AllowedMethods": ["GET", "HEAD", "PUT"],
       "AllowedHeaders": ["Content-Type", "Range"],
       "ExposeHeaders": ["Accept-Ranges", "Content-Length", "Content-Range"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

3. **Save**. Perubahan bisa butuh sampai 30 detik.

Isinya sama dengan [`deploy/r2-cors.json`](../deploy/r2-cors.json), ditambah alamat Railway. Berkas itu **tidak bisa
ditempel** di dasbor, karena formatnya untuk alat baris perintah `wrangler`. Bucket backup tidak butuh CORS.

### 1.4 Masa simpan backup 7 hari

Tidak ada yang perlu diatur di Cloudflare. Backup disimpan 7 hari oleh aplikasi sendiri (`retention: 168h` di
[`litestream.yml`](../litestream.yml)): database bisa dikembalikan ke keadaan kapan pun dalam 7 hari terakhir.

**Jangan** menambah Object lifecycle rule yang menghapus berkas, atau bucket lock, di kedua bucket. Backup yang sebagian
berkasnya hilang tidak bisa dipulihkan. Aturan bawaan R2 yang membatalkan unggahan multipart setelah 7 hari boleh dibiarkan.

## 2. Google Books (opsional)

**Cari info buku** dan info otomatis saat upload bertanya ke Google Books dulu. Open Library, yang tidak butuh key, hanya
ditanya bila Google Books gagal atau tidak menemukan bukunya. Tanpa key, hanya Open Library yang dipakai. Langkah ini boleh dilewati dan dikerjakan belakangan.
Paper dengan DOI dicari di Crossref, yang tidak butuh key.

1. Buka [Google Cloud Console](https://console.cloud.google.com), buat project baru, misalnya `agam-bookshelf`.
2. Di **APIs & Services** → **Library**, cari **Books API**, lalu **Enable** **[belum dicek]**.
3. Di **APIs & Services** → **Credentials**, pilih **Create credentials** → **API key**.
4. Batasi key itu:
   - **API restrictions**: **Restrict key**, pilih **Books API** saja.
   - **Application restrictions**: **None**. Jangan pilih "Websites", karena yang memanggil Google adalah server, bukan
     browser. Jangan pilih "IP addresses", kecuali server punya alamat IP tetap.
5. Simpan key di password manager.

Uji key dari komputermu. Dengan `read -s`, key tidak tampil dan tidak masuk riwayat terminal:

```sh
read -rs KEY    # tempel key, lalu Enter
curl -s -H "X-Goog-Api-Key: $KEY" "https://www.googleapis.com/books/v1/volumes?q=isbn:9780134494166&country=ID" | head -n 20
unset KEY
```

Hasil yang benar memuat `"totalItems"`. Kuota harian terlihat di tab **Quotas** pada halaman Books API.

## 3. Railway: menjalankan aplikasi

### 3.1 Paket

Railway memberi masa coba 30 hari dengan kredit $5. Untuk pemakaian tetap, pilih **Hobby** ($5 per bulan, termasuk
pemakaian $5). Pada masa coba, akun yang belum terverifikasi dibatasi koneksi keluarnya, sehingga R2 mungkin tidak
terjangkau. Hubungkan akun GitHub, dan bila perlu buka `railway.com/verify`.

### 3.2 Service dari repo GitHub

1. Di Railway, buat project baru dan pilih **Deploy from GitHub repo**.
2. Saat diminta, pasang aplikasi Railway di GitHub dan beri akses ke repo `bryanagamk/agam-bookshelf` saja. Dengan akses
   ini repo boleh dijadikan privat lagi. Bila deploy berhenti setelah itu, periksa akses aplikasi Railway di pengaturan
   GitHub, lalu putuskan dan sambungkan lagi repo di Settings service **[belum dicek]**.
3. Pilih branch **`master`**.
4. Railway menemukan `Dockerfile` di folder utama dan membangun image darinya. Jangan mengisi Build Command, Start Command,
   atau Root Directory: Start Command menggantikan skrip yang memulihkan dan menjalankan backup.

Deploy pertama **akan gagal** dengan pesan `database backup is not configured`, karena variabelnya belum ada. Itu benar;
lanjutkan saja.

### 3.3 Alamat (domain)

1. Buka service → **Settings** → **Networking** → **Public Networking** → **Generate Domain**.
2. Bila ditanya port, isi **`8080`**.
3. Catat alamatnya, misalnya `https://agam-bookshelf-contoh.up.railway.app`.
4. Kerjakan [§1.3 CORS](#13-cors-di-bucket-buku) dengan alamat ini.

Pakai alamat ini dulu untuk mencoba. Domain sendiri dipasang belakangan, lihat [§3.7](#37-domain-sendiri).

### 3.4 Volume

Volume adalah disk yang tetap ada saat aplikasi diperbarui. Database ada di sana.

1. Klik kanan service di kanvas project → **Attach Volume**.
2. Isi mount path persis **`/data`**.

Tanpa volume aplikasi tetap terlihat berjalan, tetapi database hilang dan harus dipulihkan dari backup pada setiap deploy.

### 3.5 Pengaturan service

| Pengaturan | Nilai | Sebabnya |
| :--- | :--- | :--- |
| Healthcheck Path | `/healthz` | Menjawab 200 bila server dan database siap |
| Healthcheck Timeout | biarkan 300 detik | Restore dari backup ikut dihitung di waktu ini |
| Replicas | 1 | Dua server yang menulis ke satu bucket merusak backup. Service dengan volume memang tidak bisa punya replika |
| Overlap | 0 (bawaan) | Server lama harus berhenti sebelum yang baru mulai |
| Draining | **30 detik** | Bawaannya 0: server langsung dimatikan, dan tulisan terakhir mungkin belum ter-backup. Paling sedikit 20; berhenti terlama yang pernah terukur 21,4 detik. Diatur lewat variabel di [§4](#4-variabel-environment) |
| Serverless / App Sleeping | mati | Backup dan pembersihan berjalan di latar |
| Auto deploy | matikan selama mencoba | Setiap commit di `master`, juga yang hanya mengubah dokumen, memicu deploy baru |

Setiap deploy membuat aplikasi mati sebentar. Itu normal untuk service dengan volume.

### 3.6 Isi variabel, lalu deploy

1. Buka service → **Variables** dan isi semua yang wajib di [§4](#4-variabel-environment).
2. Periksa perubahan yang menunggu di kanvas, lalu tekan **Deploy**.
3. Buka log deployment. Yang benar memuat, berurutan:

   ```text
   entrypoint: no database at /data/library.db, restoring from the replica if there is one
   entrypoint: WARNING: bucket agam-bookshelf-db has no backup, starting with a NEW EMPTY database
   entrypoint: database backup is on (bucket: agam-bookshelf-db)
   ... "msg":"created the first admin from ADMIN_EMAIL"
   ... "msg":"listening"
   ```

   Peringatan `NEW EMPTY database` benar **hanya** pada deploy pertama. Bila muncul lagi kemudian, berhenti dan baca
   [Bucket salah](runbook.md#bucket-salah).
4. Buka `https://<alamat>/healthz`. Jawabannya memuat `"status":"ok"` dan `"db":"ok"`.

Bila tidak seperti ini, lihat [§7](#7-gejala-umum).

### 3.7 Domain sendiri

Setelah daftar uji di [§6](#6-daftar-uji-setelah-deploy) lulus dengan alamat Railway:

1. **Settings** → **Networking** → tambahkan custom domain `book.agamtech.id`, port `8080`.
2. Railway menampilkan dua record DNS: **CNAME** dan **TXT**. Tambahkan keduanya di pengelola DNS `agamtech.id`. Tanpa
   record TXT, alamatnya menjawab 404.
3. Bila DNS-nya di Cloudflare, pilih **DNS only** (awan abu-abu). Dengan proxy menyala, server mungkin melihat alamat
   Cloudflare, bukan alamat pengunjung, dan kunci login bisa mengenai orang lain **[belum dicek]**.
4. Tunggu sertifikat HTTPS terbit, biasanya kurang dari satu jam.
5. Ubah `APP_BASE_URL` menjadi `https://book.agamtech.id`, lalu deploy.
6. Pastikan alamat itu ada di CORS ([§1.3](#13-cors-di-bucket-buku)).

Semua orang perlu masuk lagi di alamat baru, karena sesi login berlaku per alamat. Setelah langkah 5, alamat Railway
yang lama tidak bisa lagi dipakai untuk masuk atau mengubah data.

## 4. Variabel environment

Isi nilainya **tanpa tanda kutip**. Semua contoh di bawah palsu.

| Nama | Wajib? | Dari mana | Contoh palsu |
| :--- | :--- | :--- | :--- |
| `PORT` | Disarankan | Isi `8080`, sama dengan port domain | `8080` |
| `DB_PATH` | Opsional | Sudah diisi oleh image. Bila diisi, harus di dalam volume | `/data/library.db` |
| `SESSION_SECRET` | **Wajib** | Hasil `openssl rand -base64 48`; paling sedikit 32 karakter. Bila diganti, semua orang harus masuk lagi | `contoh-palsu-jangan-dipakai-0123456789abcdef` |
| `ADMIN_EMAIL` | **Wajib** | Email untuk akun admin pertama | `admin@example.com` |
| `ADMIN_PASSWORD` | **Wajib** | Kata sandi awal admin, 8–128 karakter. Buat di password manager | `contoh-kata-sandi-palsu` |
| `APP_BASE_URL` | **Wajib** | Alamat aplikasi dari [§3.3](#33-alamat-domain) | `https://agam-bookshelf-contoh.up.railway.app` |
| `R2_ENDPOINT` | **Wajib** | Endpoint dari [§1.2](#12-buat-token-dengan-hak-seperlunya), tanpa nama bucket | `https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com` |
| `R2_BUCKET` | **Wajib** | Nama bucket **buku** | `agam-bookshelf` |
| `R2_ACCESS_KEY_ID` | **Wajib** | Access Key ID dari token | `contoh-access-key-id` |
| `R2_SECRET_ACCESS_KEY` | **Wajib** | Secret Access Key dari token | `contoh-secret-access-key` |
| `LITESTREAM_BUCKET` | **Wajib** | Nama bucket **backup** | `agam-bookshelf-db` |
| `LITESTREAM_ENDPOINT` | **Wajib** | Sama dengan `R2_ENDPOINT` | `https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com` |
| `GOOGLE_BOOKS_API_KEY` | Opsional | Key dari [§2](#2-google-books-opsional). Kosong = hanya Open Library | `contoh-key-google` |
| `SERVICE_WORKER` | Opsional | Hanya untuk keadaan darurat: `off` mematikan mode offline aplikasi, lihat [runbook](runbook.md#9-mematikan-service-worker). Bawaan `on` | `on` |
| `MAX_UPLOAD_MB` | Opsional | Batas ukuran satu PDF, 1–5120. Bawaan 500 | `500` |
| `GOMEMLIMIT` | Disarankan | Batas lunak memori, lihat [runbook §8](runbook.md#8-berhenti-exit-code-dan-memori) | `200MiB` |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | Disarankan | Dibaca oleh Railway, bukan aplikasi: waktu berhenti sebelum dimatikan paksa | `30` |

Tidak perlu diisi: `STORAGE_LOCAL_DIR`, `S3_TEST_*`, dan `VITE_USE_MOCK` di `.env.example` hanya untuk pengembangan.

Simpan nilai rahasia di password manager sebelum memilih **Seal** di Railway: nilai yang di-seal tidak bisa dilihat lagi.

## 5. Masuk pertama kali dan ganti kata sandi

1. Buka alamat aplikasi. Masuk dengan `ADMIN_EMAIL` dan `ADMIN_PASSWORD`.
2. Buka menu akun → **Profil** → bagian **Kata sandi**. Isi kata sandi saat ini dan yang baru, lalu **Ganti kata sandi**.
   Aplikasi **tidak** mengingatkan admin pertama untuk ini, jadi lakukan sekarang.
3. Simpan kata sandi baru di password manager.

`ADMIN_EMAIL` dan `ADMIN_PASSWORD` hanya dipakai saat database belum punya pengguna sama sekali. Mengubahnya setelah itu
tidak mengubah akun. Keduanya tetap harus terisi; tanpa itu server tidak mau start.

Lima kali salah kata sandi mengunci login dari alamat IP itu selama 15 menit.

## 6. Daftar uji setelah deploy

Kerjakan **sebelum** mengunggah buku sungguhan dalam jumlah banyak.

- [ ] **1. Sehat.** `/healthz` memuat `"status":"ok"`. Bagian `version` seharusnya berisi kode commit yang di-deploy
  **[belum dicek]**.
- [ ] **2. Masuk dari ponsel**, dengan kata sandi baru.
- [ ] **3. Unggah PDF dari ponsel.** **Kelola** → **Unggah buku** → **Pilih PDF**. Buku muncul di **Katalog**, dan di
  bucket buku ada berkas di folder `books/`.
- [ ] **4. Sampul.** Sampul terlihat di katalog, dan ada berkas di folder `covers/`.
- [ ] **5. Baca.** Tekan **Mulai membaca**, pindah beberapa halaman, tutup, buka lagi. Buku terbuka di halaman terakhir,
  dan tombolnya menjadi **Lanjutkan · hlm. N**.
- [ ] **6. Cari info dengan ISBN.** Halaman buku → tombol **⋯** (Kelola buku) → **Edit buku**. Isi ISBN, misalnya
  `9780134494166`, lalu **Cari info buku**. Pilih hasilnya, centang isian yang mau dipakai, tekan **Pakai … isian**,
  lalu **Simpan** di formulir. Yang sudah tercentang hanya isian yang masih kosong.
- [ ] **7. Cari info dengan judul dan penulis.** Buka lagi **Cari info buku**, isi misalnya `Laskar Pelangi` dan
  `Andrea Hirata`, lalu tekan **Cari**.
  Tiap hasil menyebut sumbernya. Hasil dari Open Library **tidak** membuktikan key Google benar; ujinya ada di
  [§2](#2-google-books-opsional).
- [ ] **8. Unduh.** Sebagai admin: tombol ikon panah ke bawah (Unduh PDF) di sebelah tombol baca. Berkasnya terbuka dan bernama sesuai judul buku.
  Sebagai pembaca tombol itu baru muncul setelah admin menyalakan unduhan buku tersebut di **Kelola → Koleksi**.
- [ ] **9. Backup muncul di R2.** Di bucket **backup** ada folder `db/` berisi berkas. Cari `level=ERROR` di log Railway
  (baris dari Litestream): tidak boleh ada. Log aplikasi memakai bentuk lain, `"level":"ERROR"`, dan juga tidak
  boleh ada: pengguna yang pindah halaman saat katalog dimuat dicatat sebagai `INFO` dengan status 499.
  Penjelasannya di [runbook §2](runbook.md#2-memantau-backup).
- [ ] **10. Redeploy.** Tekan **Redeploy**. Setelah hidup lagi, buku dan posisi baca masih ada, dan log **tidak** memuat
  `NEW EMPTY database`.
- [ ] **11. Uji restore A**, di bawah.
- [ ] **12. Uji restore B**, di bawah. Hanya selama isinya masih percobaan.
- [ ] **13. Uji kunci login**, di bawah. Wajib lulus sebelum mengundang pengguna lain.

### Uji restore A: salinan backup bisa dibuka

Tidak mengganggu server. Pasang [Railway CLI](https://docs.railway.com/cli), jalankan `railway login`, `railway link`,
lalu `railway ssh`. Di dalamnya:

```sh
litestream restore -config /etc/litestream.yml -integrity-check full -o /tmp/uji.db /data/library.db && ls -l /tmp/uji.db
```

Lulus bila muncul `post-restore integrity check passed` dan ukuran berkasnya. Hapus salinannya, karena berisi data semua
pengguna:

```sh
rm -f /tmp/uji.db*
```

### Uji restore B: volume hilang

Ini meniru kejadian terburuk. Catat dulu jumlah buku dan judul terakhir.

1. Tunggu satu menit setelah perubahan terakhir, dan pastikan butir 9 lulus.
2. Lepaskan (detach) volume dari service. **Jangan dihapus.** **[belum dicek]**
3. Pasang volume **baru** yang kosong dengan mount path `/data`, lalu **Deploy**.
4. Log harus memuat `database restored from the replica`. Kata sandi baru, buku, sampul, dan posisi baca harus sama
   seperti sebelumnya.
5. Bila yang muncul `NEW EMPTY database`, uji ini **gagal**. Hentikan service dan ikuti
   [Bucket salah](runbook.md#bucket-salah). Data masih ada di volume lama.
6. Setelah semuanya terbukti kembali, volume lama boleh dihapus. Jangan memasangnya lagi: isinya sudah usang. Baca
   [runbook §3](runbook.md#3-volume-hilang-restore-otomatis) bila terpaksa.

### Uji kunci login: tiap orang punya alamat sendiri

Lima kali salah kata sandi mengunci login dari satu alamat IP. Server mengambil alamat itu dari Railway, dan belum terbukti
bahwa yang diterima benar-benar alamat pengunjung **[belum dicek]**.

1. Siapkan dua perangkat di jaringan **berbeda**: ponsel dengan Wi-Fi dimatikan (data seluler), dan komputer di Wi-Fi. Keluar
   dari akun di keduanya.
2. Di ponsel, cari "what is my IP" dan catat alamatnya.
3. Di ponsel, masuk dengan kata sandi yang salah 5 kali. Percobaan keenam harus menampilkan hitungan mundur.
4. **Segera** setelah itu, masuk dari komputer dengan kata sandi yang benar.
5. Di log Railway, cari `login locked after repeated failures` dan lihat nilai `ip`.

| Hasil | Artinya |
| :--- | :--- |
| Komputer bisa masuk, dan `ip` sama dengan alamat ponsel | **Lulus** |
| Komputer ikut terkunci, atau `ip` bukan alamat ponsel | **Gagal.** Server melihat alamat perantara milik Railway |
| Ponsel tidak terkunci setelah 5 kali salah | **Gagal.** Alamat yang dilihat server berganti-ganti, jadi tebakan kata sandi tidak dibatasi |

Pada IPv6, bagian belakang alamat boleh berbeda karena ponsel bisa memakai beberapa alamat; empat kelompok pertama harus sama.

**Akibatnya bila gagal:** siapa pun di internet bisa mengunci login semua orang, termasuk kamu, selama 15 menit, dan
mengulanginya terus. Yang sudah masuk tidak terganggu. Jangan bagikan alamat aplikasi dulu, dan laporkan nilai `ip` dari log;
ini harus diperbaiki di kode, bukan di pengaturan Railway.

Kunci hilang setelah 15 menit, atau setelah redeploy. Ulangi uji ini setelah memasang [domain sendiri](#37-domain-sendiri),
karena jalurnya bisa berbeda.

## 7. Gejala umum

Buka log deployment di Railway dan cari potongan pesan ini. Pesan `entrypoint:` dan pesan backup lainnya dijelaskan di
[runbook §2](runbook.md#2-memantau-backup).

### Server tidak mau start

| Di log | Artinya | Yang dilakukan |
| :--- | :--- | :--- |
| `database backup is not configured, refusing to start; missing: ...` | Variabel yang disebut belum diisi | Isi, lalu deploy |
| `invalid configuration, refusing to start` | Daftar `problems` menyebut setiap variabel yang salah | Perbaiki semuanya sekaligus |
| `... must be an http(s) URL without path` | Alamat memuat nama bucket atau path lain | Endpoint hanya sampai `.com` |
| `SESSION_SECRET must be at least 32 bytes` | Terlalu pendek | Buat dengan `openssl rand -base64 48` |
| `ADMIN_EMAIL is not usable` atau `ADMIN_EMAIL must be an email address` | Email salah tulis, atau berisi spasi atau karakter tak terlihat, sering karena salin-tempel | Ketik ulang dengan tangan |
| `restore failed; not starting with an empty database` | Bucket backup tidak terbaca. Baris di atasnya menyebut sebabnya: `NoSuchBucket`, `SignatureDoesNotMatch`, `AccessDenied` | Periksa nama bucket, endpoint, kedua key, dan bucket yang boleh diakses token |
| Berhenti lama di `restoring from the replica` | Endpoint tidak menjawab, atau koneksi keluar dibatasi ([§3.1](#31-paket)) | Periksa endpoint dan verifikasi akun |
| `belongs to another bucket` | `LITESTREAM_BUCKET` atau `LITESTREAM_ENDPOINT` berubah | [Bucket salah](runbook.md#bucket-salah). Jangan hapus apa pun |
| `/data is not writable` | Container tidak dijalankan sebagai root | Hapus pengaturan user atau `RAILWAY_RUN_UID` |
| Log berisi `listening`, tetapi healthcheck gagal | Path atau port salah | Path `/healthz`, `PORT` = `8080` |

### Server berjalan, tetapi ada yang salah

| Gejala | Kemungkinan sebab | Yang dilakukan |
| :--- | :--- | :--- |
| Log: `cleaning up the storage failed` saat start | Bucket **buku** tidak terbaca. Server tetap start, tetapi unggah dan baca akan gagal | Periksa `R2_BUCKET`, `R2_ENDPOINT`, dan token |
| Unggahan berhenti dengan "Berkas gagal dikirim. Periksa koneksi", padahal internet lancar | CORS bucket buku belum ada atau alamatnya tidak persis sama | [§1.3](#13-cors-di-bucket-buku) |
| "Penyimpanan di server menolak berkas ini (kode 403)" | Token hanya bisa membaca, atau tidak mencakup bucket buku | [§1.2](#12-buat-token-dengan-hak-seperlunya) |
| Katalog terbuka, tetapi buku tidak bisa dibaca | CORS, atau berkasnya tidak ada di `books/` | [§1.3](#13-cors-di-bucket-buku) |
| Tidak bisa masuk, dan log berisi `request from another origin refused` | `APP_BASE_URL` tidak sama dengan alamat yang dibuka | Samakan, lalu deploy |
| Log: `Fetch Info: provider problem` dengan `google_books: status 400` | Key Google salah | Buat atau salin ulang key |
| ... dengan `google_books: status 403` | Books API belum aktif, pembatasan key salah, atau Google tidak mengenali lokasi server | Uji key dengan perintah di [§2](#2-google-books-opsional). Bila berhasil di komputermu tetapi 403 di Railway, laporkan |
| ... dengan `google_books: status 429` | Kuota habis | Coba lagi besok |
| Log: `login locked after repeated failures` | 5 kali salah kata sandi | Tunggu 15 menit |
| Log: `level=ERROR` dari Litestream | **Backup sedang tidak berjalan** | [Runbook §2](runbook.md#2-memantau-backup), hari itu juga |
| `database or disk is full` | Volume penuh | [Runbook §6](runbook.md#6-volume-penuh). Jangan restart dulu |

`/healthz` tetap menjawab sehat walaupun backup gagal, jadi periksa log secara berkala.

## 8. Mundur dan biaya

### Kembali ke versi sebelumnya

1. Buka **Deployments**, cari versi terakhir yang baik, lalu pilih **Rollback** di menunya.
2. Rollback memakai image **dan variabel** dari versi itu. Bila variabel sempat berubah, terutama `LITESTREAM_BUCKET`,
   periksa lagi setelahnya.
3. Image lama hanya disimpan sementara: 72 jam di paket Hobby. Setelah itu pakai **Redeploy** pada versi lama, yang
   membangun ulang.

Rollback **tidak** mengembalikan database. Server lama tetap bisa start dengan database yang lebih baru, dan mencatat
`database has a migration this build does not know`. Untuk mengembalikan **data**, misalnya buku yang terhapus, ikuti
[runbook §4.2](runbook.md#42-mengganti-database-production). PDF yang sudah dihapus dari R2 tidak ikut kembali.

> **Perhatian, buku privat:** versi sebelum AB-055 tidak mengenal buku privat. Selama versi seperti itu berjalan,
> **semua** buku privat terlihat dan bisa dibuka oleh semua pembaca. Bila ada buku privat, jangan kembali ke versi
> itu; perbaiki dengan versi baru, atau hentikan dulu servernya.

> **Perhatian, anotasi:** versi sebelum AB-061 mengabaikan `Idempotency-Key`. Rollback ke sana tidak menghilangkan
> anotasi, tetapi selama versi itu berjalan, highlight, catatan, atau bookmark yang dikirim lewat koneksi yang putus
> bisa tersimpan dua kali atau muncul lagi setelah dihapus. Kuncinya juga tidak dicatat, jadi catatan halaman yang
> terkirim tepat sebelum kembali ke versi baru, tanpa jawaban yang sampai, bisa menjadi dua. Hapus saja salah satunya.

> **Perhatian, pencapaian membaca:** versi sebelum AB-060 tidak mencatat halaman yang dibaca, tetapi yang sudah tercatat
> tetap ada, dan menghapus buku atau pengguna tetap benar. Aplikasi yang sudah mencatat menyimpan bacaannya di perangkat
> dan mengirimnya setelah versi baru kembali, selama penggunanya tidak keluar akun dan jaraknya tidak lebih dari 90 hari.
> Yang bisa hilang dari pencapaian: buku yang selesai dibaca lalu dihapus selama versi lama berjalan.

### Berhenti memakai

Hapus deployment yang aktif (**Remove**). Volume dan kedua bucket tetap ada, dan volume tetap ditagih. Untuk hidup lagi,
deploy ulang dengan variabel yang sama. Jangan menghapus bucket sebelum PDF dan salinan database diambil.

### Biaya

Harga dari dokumentasi resmi, dilihat 23 Desember 2026. Periksa lagi sebelum memutuskan.

| Yang ditagih | Harga | Perkiraan |
| :--- | :--- | :--- |
| Railway Hobby | $5 per bulan, termasuk pemakaian $5 | Satu server kecil biasanya masih di dalamnya |
| Memori Railway | $10 per GB per bulan | ±$0,60 bila rata-rata 60 MB |
| CPU Railway | $20 per vCPU per bulan | Kecil; naik saat memproses PDF |
| Volume Railway | $0,15 per GB per bulan | Di bawah $1 |
| Data keluar Railway | $0,05 per GB | Kecil: PDF dikirim langsung dari R2. Backup juga dihitung |
| Penyimpanan R2 | 10 GB pertama gratis, lalu $0,015 per GB per bulan; $0,0185 mulai 1 Januari 2027 (pelanggan lama: 15 Maret 2027) | 50 GB PDF ≈ $0,60–$0,74 per bulan |
| Operasi R2 | 1 juta operasi tulis dan daftar (Class A) dan 10 juta operasi baca (Class B) per bulan gratis | Backup saat diam ±6 permintaan per menit, atau ±260.000 per bulan |
| Data keluar R2 | Gratis | — |
| Google Books | Tanpa biaya, dengan kuota harian **[belum dicek]** | — |

Yang perlu diperhatikan:

- Pasang **email alert** di halaman Usage Railway. Hati-hati dengan **hard limit**: bila tercapai, aplikasi dimatikan.
- Server percobaan kedua menggandakan permintaan backup. Hapus bila tidak dipakai.
- PDF dan sampul **tidak punya backup**; hanya database yang di-backup. Simpan PDF asli di tempat lain.

## Sumber

- Cloudflare R2: [token](https://developers.cloudflare.com/r2/api/tokens/),
  [CORS](https://developers.cloudflare.com/r2/buckets/cors/),
  [bucket](https://developers.cloudflare.com/r2/buckets/create-buckets/),
  [lifecycle](https://developers.cloudflare.com/r2/buckets/object-lifecycles/),
  [harga](https://developers.cloudflare.com/r2/pricing/)
- Railway: [volume](https://docs.railway.com/volumes/reference),
  [healthcheck](https://docs.railway.com/deployments/healthchecks),
  [teardown](https://docs.railway.com/deployments/deployment-teardown),
  [domain](https://docs.railway.com/networking/domains/working-with-domains),
  [variabel](https://docs.railway.com/variables),
  [auto deploy](https://docs.railway.com/deployments/github-autodeploys),
  [rollback](https://docs.railway.com/deployments/deployment-actions),
  [harga](https://docs.railway.com/pricing/plans),
  [batas biaya](https://docs.railway.com/pricing/cost-control)
- Google: [Books API](https://developers.google.com/books/docs/v1/using),
  [pembatasan API key](https://docs.cloud.google.com/docs/authentication/api-keys)
