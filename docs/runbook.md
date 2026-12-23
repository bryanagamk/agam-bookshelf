# Runbook: backup, restore, dan gangguan database

Untuk siapa pun yang mengoperasikan Agam Bookshelf. Bagian deploy dan rollback ditambahkan di AB-039.

**Status uji.** Semua perintah di blok `sh` di bawah sudah dijalankan dengan image production di Docker, dengan MinIO
sebagai pengganti R2. Railway dan R2 asli belum tersedia; yang baru bisa diuji di sana ditandai **[AB-039]** dan
dikumpulkan di [bagian terakhir](#9-belum-diuji-ab-039).

## Ringkasan

| Hal | Nilai |
| :--- | :--- |
| Isi `/data` | `library.db`, `library.db-wal`, `library.db-shm`, dan `.library.db-litestream/` (catatan kerja Litestream) |
| Yang di-backup | Hanya database, ke `LITESTREAM_BUCKET` di bawah prefix `db/`. PDF dan cover ada di `R2_BUCKET` dan **tidak** punya backup |
| Kehilangan data bila volume hilang | Tulisan **±2 detik terakhir**; lihat [§1](#1-berapa-banyak-data-yang-bisa-hilang) |
| Bisa mundur sampai | 7 hari (`snapshot.retention` di `litestream.yml`) |
| Restore otomatis | Saat container start dan `library.db` tidak ada atau berukuran 0 |

Aturan yang selalu berlaku:

1. **Jangan menghapus apa pun lebih dulu.** Pindahkan file ke folder lain di volume, hapus setelah semuanya pulih.
2. **Satu bucket backup hanya untuk satu server yang berjalan.** Dua server yang menulis ke bucket yang sama merusak
   backup. Staging wajib punya `LITESTREAM_BUCKET` sendiri.
3. **Matikan server sebelum menyentuh `library.db`.** Perkecualian: perintah SQL di §7.
4. `/healthz` tetap menjawab 200 saat backup gagal atau volume penuh. Pantau log ([§2](#2-memantau-backup)).

## Persiapan

Isi sesuai keadaanmu; perintah lain memakai variabel ini. `ENV_FILE` berisi semua variabel wajib dari
[`.env.example`](../.env.example), satu `NAMA=nilai` per baris **tanpa tanda kutip**, dan tidak boleh masuk git.

```sh
IMAGE=agam-bookshelf:local      # hasil `make docker-build`
CONTAINER=bookshelf
VOLUME=bookshelf-data
ENV_FILE=.env.production
```

Menjalankan server, dan `sql` untuk menjalankan satu perintah SQL (image production tidak memuat alat SQLite):

```sh
run_server() {
  docker run -d --name "$CONTAINER" --env-file "$ENV_FILE" -e PORT=8080 -e DB_PATH=/data/library.db \
    -v "$VOLUME:/data" -p 127.0.0.1::8080 "$IMAGE"
}
stop_server() { docker stop -t 30 "$CONTAINER" && docker rm "$CONTAINER"; }
# Perintah satu kali dengan image, env, dan volume yang sama, tanpa menjalankan server.
tool() {
  docker run --rm --env-file "$ENV_FILE" -e DB_PATH=/data/library.db -v "$VOLUME:/data" \
    --entrypoint "$1" "$IMAGE" "${@:2}"
}
sql() { docker run --rm --network none -v "$VOLUME:/data" python:3.13-alpine python3 -m sqlite3 /data/library.db "$1"; }
```

```sh
run_server
```

Di Railway **[AB-039]**: `docker logs` = tab Logs; `docker exec` = `railway ssh`; mematikan server tetapi tetap bisa masuk
ke volume = ganti sementara Start Command menjadi `sleep infinity` dan kosongkan healthcheck path. Untuk `sql`, pasang
alatnya di dalam container (hilang lagi saat deploy berikutnya): `apk add --no-cache sqlite`, lalu
`sqlite3 /data/library.db "..."`.

## 1. Berapa banyak data yang bisa hilang

| Kejadian | Yang hilang |
| :--- | :--- |
| Restart atau redeploy biasa (SIGTERM) | Tidak ada. Sisa perubahan diunggah sebelum proses berhenti |
| Proses mati mendadak (SIGKILL, OOM), volume selamat | Tidak ada tulisan yang sudah selesai; yang belum terunggah diunggah saat start berikutnya |
| Mesin mati mendadak, volume selamat | Mungkin tulisan terakhir (`synchronous=NORMAL`); database tidak rusak |
| **Volume hilang** saat backup sehat | **±2 detik terakhir**. Terukur 0,4–2,1 detik dalam 5 percobaan dengan ±45 tulisan/detik |
| **Volume hilang** saat backup gagal | **Semua sejak unggahan terakhir yang berhasil**. Karena itu log wajib dipantau |

Angka ±2 detik berasal dari dua langkah yang masing-masing berjalan tiap 1 detik: menyalin perubahan dari WAL, lalu
mengunggahnya (`sync-interval: 1s`). Ini dinilai cukup untuk perpustakaan pribadi: yang hilang paling banyak satu dua
highlight. Menaikkan `sync-interval` mengurangi jumlah request ke R2 dan memperbesar kehilangan sebesar itu juga.

## 2. Memantau backup

Cari baris error dari Litestream. Tidak ada hasil berarti sehat:

```sh
docker logs --since 24h "$CONTAINER" 2>&1 | grep 'level=ERROR'
```

| Pesan | Arti |
| :--- | :--- |
| `msg="monitor error"` | Unggahan gagal: R2 tidak terjangkau, key salah, atau bucket hilang saat server berjalan |
| `msg="sync error"` | Bucket atau key sudah salah sejak start (`NoSuchBucket`, `SignatureDoesNotMatch`), atau WAL tidak terbaca |
| `msg="compaction failed"`, `msg="retention enforcement failed"` | Biasanya menyertai salah satu di atas |
| `msg="disk full while staging ltx file..."` | Volume penuh: [§6](#6-volume-penuh) |
| `msg="replica sync recovered"` atau `msg="sync recovered"` (INFO) | Sudah pulih sendiri |

Litestream mencoba lagi terus dengan jeda yang makin panjang sampai 5 menit, dan pesan yang sama ditulis paling sering
tiap 30 detik. Selama bucket tidak terjangkau server tetap melayani pengguna, tetapi **tidak ada backup**. Yang sudah
ditulis disimpan di volume dan diunggah setelah pulih. Yang perlu diperiksa: `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, dan izin tulis key itu ke bucket backup. Setelah variabel diperbaiki, restart.

Buktikan bahwa backup mutakhir: transaksi terakhir di volume harus sama dengan `txid range` terakhir di bucket (beda
sesaat setelah ada tulisan itu wajar).

```sh
docker exec "$CONTAINER" ls /data/.library.db-litestream/ltx/0 | tail -n 1
docker exec "$CONTAINER" litestream restore -dry-run -config /etc/litestream.yml -o /tmp/none.db /data/library.db
```

`-dry-run` hanya membaca dan tidak menulis file.

Pesan saat start yang perlu dikenali:

| Pesan `entrypoint:` | Arti |
| :--- | :--- |
| `database restored from the replica` | Volume kosong, database dikembalikan dari backup |
| `WARNING: bucket ... has no backup, starting with a NEW EMPTY database` | Benar **hanya** untuk instalasi baru. Selain itu bucket-nya salah: matikan server, perbaiki `LITESTREAM_BUCKET`, lalu ikuti [§4.2](#42-mengganti-database-production) |
| `ERROR: restore failed; not starting with an empty database` | Bucket tidak terbaca; server sengaja tidak start. Baris di atasnya berisi sebabnya |
| `ERROR: database backup is not configured` | Variabel yang disebut belum diisi |

Bila endpoint menerima koneksi tetapi tidak pernah menjawab, container menunggu di pesan `restoring from the replica`
tanpa error (teramati lebih dari 60 detik).

## 3. Volume hilang: restore otomatis

Tidak ada yang perlu dilakukan selain menjalankan container dengan volume baru dan env yang sama. Contoh lengkapnya, yang
juga bisa dipakai sebagai latihan (**menghapus volume**, jadi bukan di production):

```sh
stop_server
docker volume rm "$VOLUME"
run_server
```

```sh
docker logs "$CONTAINER" 2>&1 | grep entrypoint
sql "SELECT count(*) FROM books"
```

Restore yang terputus (SIGTERM atau SIGKILL) aman: Litestream menulis ke `library.db.tmp` dan baru mengganti namanya
setelah lengkap dan lolos pemeriksaan, jadi start berikutnya mengulang dari awal. Database 247 MB siap dalam 6,5 detik
dengan MinIO lokal; dari R2 lebih lama.

## 4. Restore manual

### 4.1 Mengambil salinan, tanpa mengganggu server

Untuk latihan berkala (usul: sebulan sekali) atau melihat data lama. Hasilnya `restored/library.db` di folder sekarang.

```sh
mkdir -p restored
docker run --rm --env-file "$ENV_FILE" -e DB_PATH=/data/library.db -v "$PWD/restored:/restored" \
  --entrypoint litestream "$IMAGE" \
  restore -config /etc/litestream.yml -integrity-check full -o /restored/library.db /data/library.db
docker run --rm --network none -v "$PWD/restored:/data" python:3.13-alpine \
  python3 -m sqlite3 /data/library.db "SELECT count(*) FROM books"
```

Salinan ini berisi email dan hash password semua pengguna: hapus setelah selesai.

### 4.2 Mengganti database production

Dipakai untuk mundur ke waktu tertentu (misalnya buku terhapus tidak sengaja) atau bila database di volume tidak bisa
dipakai. Semua yang ditulis setelah waktu itu hilang dari database yang berjalan.

1. Pilih waktunya, dalam UTC. Hasilnya tidak pernah lebih baru dari itu, tetapi bisa sampai 30 detik lebih lama bila
   waktunya lebih dari 5 menit yang lalu. Tanpa `-timestamp`, hasilnya keadaan terbaru.

   ```sh
   WHEN=2026-01-31T08:15:00Z
   ```

2. Matikan server dan sisihkan **semua** file database. File `-wal` yang tertinggal membuat restore menolak jalan.

   ```sh
   stop_server
   tool sh -c 'mkdir /data/old && mv /data/library.db* /data/.library.db-litestream /data/old/'
   ```

3. Restore, lalu jalankan server.

   ```sh
   tool litestream restore -config /etc/litestream.yml -integrity-check quick -timestamp "$WHEN" /data/library.db
   run_server
   ```

4. Periksa isinya. Backup berlanjut dari keadaan ini; riwayat sebelumnya tetap ada di bucket sampai 7 hari, jadi salah
   pilih waktu masih bisa diulang. Setelah yakin:

   ```sh
   sql "SELECT count(*), max(created_at) FROM books"
   docker exec "$CONTAINER" rm -r /data/old
   ```

`no matching backup files available` berarti `WHEN` lebih tua dari backup tertua. PDF yang sudah dihapus dari `R2_BUCKET`
tidak ikut kembali.

## 5. Database korup

Gejala: container terus gagal start dengan `file is not a database` atau `database disk image is malformed`, atau pesan
yang sama muncul di log server yang sedang berjalan. Restart tidak menolong, karena restore otomatis hanya jalan bila `library.db` tidak ada.

1. Sisihkan file yang rusak, lalu start. Backup terbaru dipulihkan otomatis.

   ```sh
   stop_server
   tool sh -c 'mkdir /data/bad && mv /data/library.db* /data/.library.db-litestream /data/bad/'
   run_server
   ```

2. Periksa hasilnya. Harus `('ok',)`:

   ```sh
   sql "PRAGMA integrity_check"
   ```

3. Bila kerusakannya sudah ikut ter-backup, langkah 1 berhenti dengan `post-restore integrity check` atau langkah 2 tidak
   `ok`: pakai [§4.2](#42-mengganti-database-production) dengan waktu sebelum kerusakan terjadi.
4. Setelah pulih, hapus file lama: `docker exec "$CONTAINER" rm -r /data/bad`.

`integrity_check` tidak menemukan indeks pencarian yang tidak cocok dengan isi tabelnya: periksa itu lewat
[§7](#7-membangun-ulang-indeks-pencarian).

## 6. Volume penuh

Gejala: menulis gagal dengan `database or disk is full (13)`. Server yang sedang berjalan tetap melayani baca dan
`/healthz` tetap 200, tetapi **setelah berhenti ia tidak bisa start lagi**. Jadi jangan restart sebelum ada ruang.

```sh
docker exec "$CONTAINER" df -h /data
docker exec "$CONTAINER" du -ak /data | sort -n | tail -n 8
```

1. Hapus yang jelas sisa: `/data/old`, `/data/bad`, `library.db.tmp`. Jangan menghapus `library.db-wal`: isinya data.
2. Bila tidak cukup, perbesar volume (di Railway: Settings volume **[AB-039]**).
3. Server pulih sendiri begitu ada ruang; Litestream bisa butuh sampai 5 menit. Bila sudah terlanjur mati, start lagi.

Usul: peringatan di 70% pemakaian. Ruang yang dibutuhkan kira-kira dua kali ukuran database ditambah 50 MB, karena WAL
dan catatan Litestream ada di volume yang sama dan bertambah selama bucket tidak terjangkau.

## 7. Membangun ulang indeks pencarian

Bila hasil pencarian tidak cocok dengan isinya. Aman saat server berjalan; penulis lain menunggu sebentar.

Memeriksa (tanpa error = cocok; `malformed` = indeks tidak cocok dengan tabelnya):

```sh
sql "INSERT INTO books_fts(books_fts, rank) VALUES('integrity-check', 1)"
sql "INSERT INTO highlights_fts(highlights_fts, rank) VALUES('integrity-check', 1)"
sql "INSERT INTO notes_fts(notes_fts, rank) VALUES('integrity-check', 1)"
```

Membangun ulang:

```sh
sql "INSERT INTO books_fts(books_fts) VALUES('rebuild')"
sql "INSERT INTO highlights_fts(highlights_fts) VALUES('rebuild')"
sql "INSERT INTO notes_fts(notes_fts) VALUES('rebuild')"
```

Indeks yang rusak berarti ada kode yang menulis tanpa helper `internal/db`: laporkan sebagai bug.

## 8. Berhenti, exit code, dan memori

Urutan setelah SIGTERM: server menyelesaikan request (maks. 8 detik) dan menutup database (maks. 1 detik), lalu Litestream
mengunggah sisa perubahan (maks. 10 detik). Beri waktu **minimal 20 detik** sebelum SIGKILL: `docker stop -t 30`, dan di
Railway atur draining time **[AB-039]**.

| Exit code | Arti |
| :--- | :--- |
| 0 | Berhenti bersih |
| 1 | Gagal start (lihat log), **atau** saat berhenti ada request yang menggantung atau bucket tidak terjangkau. Data di volume tetap utuh dan diunggah saat start berikutnya |
| 137 | SIGKILL: waktu berhenti terlalu pendek, atau kehabisan memori |
| 143 | SIGTERM saat restore awal; tidak ada database setengah jadi |

`GOMEMLIMIT=200MiB` di service Railway: batas lunak heap Go, dibaca oleh server dan Litestream masing-masing. Di atasnya
Go membersihkan memori lebih sering, bukan berhenti. Dalam pemakaian normal tidak berpengaruh (container idle ±25 MB);
gunanya saat PDF yang sangat rumit diproses. Jangan jauh lebih kecil: dengan 64 MiB, pemrosesan PDF terberat di test
menjadi ±45% lebih lama (sekali ukur) tanpa puncak memori yang lebih rendah.

## 9. Belum diuji [AB-039]

- Semua hal di atas terhadap **R2 asli**, terutama restore ke volume kosong dan lamanya.
- Padanan Railway di [Persiapan](#persiapan): `railway ssh`, Start Command `sleep infinity`, `apk add --no-cache sqlite`.
- Draining time ≥ 20 detik, dan bahwa deployment lama sudah berhenti sebelum yang baru memakai volume yang sama.
- Memperbesar volume dan peringatan pemakaian volume.
- Peringatan otomatis untuk `level=ERROR` di log.
- `GOMEMLIMIT` dan RAM idle di metrik Railway.
