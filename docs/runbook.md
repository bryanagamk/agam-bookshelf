# Runbook: backup, restore, dan gangguan database

Untuk siapa pun yang mengoperasikan Agam Bookshelf. Deploy pertama, variabel environment, dan kembali ke
versi sebelumnya ada di [panduan deploy ke Railway](deploy-railway.md).

**Status uji.** Semua perintah di blok `sh` di bawah sudah dijalankan dengan image production di Docker, dengan MinIO
sebagai pengganti R2. Railway dan R2 asli belum tersedia; yang baru bisa diuji di sana ditandai **[AB-039]** dan
dikumpulkan di [bagian terakhir](#11-belum-diuji-ab-039).

## Ringkasan

| Hal | Nilai |
| :--- | :--- |
| Isi `/data` | `library.db`, `library.db-wal`, `library.db-shm`, `.library.db-litestream/` (catatan kerja Litestream), dan `.backup-target` (bucket milik database ini) |
| Yang di-backup | Hanya database, ke `LITESTREAM_BUCKET` di bawah prefix `db/`. PDF dan cover ada di `R2_BUCKET` dan **tidak** punya backup |
| Kehilangan data bila volume hilang | Tulisan **±2 detik terakhir**; lihat [§1](#1-berapa-banyak-data-yang-bisa-hilang) |
| Masa simpan backup: bisa mundur sampai | 7 hari (`snapshot.retention` di `litestream.yml`) |
| Restore otomatis | Saat container start dan `library.db` tidak ada atau berukuran 0 |

Aturan yang selalu berlaku:

1. **Jangan menghapus apa pun lebih dulu.** Pindahkan file ke folder lain di volume, hapus setelah semuanya pulih.
2. **Satu bucket backup hanya untuk satu server yang berjalan.** Dua server yang menulis ke bucket yang sama merusak
   backup. Staging wajib punya `LITESTREAM_BUCKET` sendiri.
3. **Matikan server sebelum menyentuh `library.db`.** Perkecualian: perintah SQL di §7.
4. **Jangan menghapus, memindahkan, atau mengganti nama apa pun di bawah `db/` di bucket backup**, dan jangan memasang
   lifecycle rule di bucket itu: Litestream sendiri yang menghapus file lama. Bila prefix `db/` dipindah, bucket terlihat
   seperti instalasi baru, dan server start dengan database kosong **tanpa bisa mendeteksinya**.
5. `/healthz` tetap menjawab 200 saat backup gagal atau volume penuh. Pantau log ([§2](#2-memantau-backup)).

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
# Memindahkan semua file database ke folder baru di volume. Matikan server lebih dulu.
set_aside() {
  tool sh -ec 'dir=/data/old-$(date -u +%Y%m%dT%H%M%SZ); mkdir "$dir"
    for f in /data/library.db* /data/.library.db-litestream /data/.backup-target; do
      if [ -e "$f" ]; then mv "$f" "$dir/"; fi
    done
    echo "disimpan di $dir"; ls -A "$dir"'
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
| Restart atau redeploy biasa (SIGTERM) | Tidak ada. Sisa perubahan diunggah sebelum proses berhenti. Bila server dihentikan dalam ±1 detik setelah start, sisa itu baru diunggah saat start berikutnya: **jangan membuang volume sebelum itu** |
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
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, dan izin tulis key itu ke bucket backup. Setelah key atau endpoint
diperbaiki, restart. Bila yang salah adalah **bucket**, ikuti [Bucket salah](#bucket-salah).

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
| `WARNING: bucket ... has no backup, starting with a NEW EMPTY database` | Benar **hanya** untuk instalasi baru. Selain itu: [Bucket salah](#bucket-salah) |
| `ERROR: the database on the volume belongs to another bucket` | Database di volume dibuat untuk bucket lain, sedangkan bucket yang sekarang sudah berisi backup: [Bucket salah](#bucket-salah) |
| `ERROR: bucket ... has backup files, but no snapshot` | Sebagian backup hilang: [Snapshot hilang](#snapshot-hilang) |
| `ERROR: cannot list the backup` | Bucket tidak terbaca, seperti `restore failed` |
| `WARNING: the existing database is now backed up to ...` | Database di volume mulai di-backup ke bucket lain dari sebelumnya. Benar hanya bila memang pindah bucket, setelah [§4.2](#42-mengganti-database-production), atau sekali setelah memperbarui dari versi tanpa `.backup-target` |
| `ERROR: restore failed; not starting with an empty database` | Bucket tidak terbaca; server sengaja tidak start. Baris di atasnya berisi sebabnya |
| `ERROR: database backup is not configured` | Variabel yang disebut belum diisi |

Bila endpoint menerima koneksi tetapi tidak pernah menjawab, container menunggu di pesan `restoring from the replica`
tanpa error (teramati lebih dari 60 detik).

### Bucket salah

Server yang start dengan bucket yang salah tetapi kosong membuat database kosong di volume. **Jangan hanya mengganti
variabelnya**: database kosong itu akan diunggah sebagai keadaan terbaru ke backup yang asli, dan restore otomatis
setelahnya menghasilkan 0 buku. `entrypoint.sh` menolak start dalam keadaan ini, tetapi urutan yang aman tetap:

1. Matikan server dan sisihkan database kosong itu. Jangan dihapus: mungkin sudah ada yang menulis ke sana.

   ```sh
   stop_server && set_aside
   ```

2. Baru sekarang perbaiki `LITESTREAM_BUCKET`, lalu start. Backup yang asli dipulihkan otomatis.

   ```sh
   run_server
   ```

3. Periksa jumlah bukunya:

   ```sh
   sql "SELECT count(*) FROM books"
   ```

Bila hasilnya kosong atau terlalu lama, database kosong itu **sudah terlanjur** terunggah ke bucket yang benar. Backup
terbaru tidak bisa dipakai lagi: ikuti [§4.2](#42-mengganti-database-production), **wajib** dengan `-timestamp` sebelum
start pertama yang salah. Lakukan sebelum masa simpan backup lewat.

Sebaliknya, server juga menolak start bila database **di volume** yang benar: volume lama sempat dijalankan dengan
bucket kosong yang salah lalu dikembalikan, atau `LITESTREAM_ENDPOINT` berganti alamat untuk bucket yang sama. Periksa
dulu bahwa isinya memang yang terbaru:

```sh
sql "SELECT count(*), max(created_at) FROM books"
```

Bila benar, hapus catatannya lalu start. Isi volume menjadi keadaan terbaru di bucket:

```sh
docker rm -f "$CONTAINER"
tool rm /data/.backup-target && run_server
```

Pindah ke bucket baru yang masih kosong tidak butuh langkah tambahan: ganti variabelnya dan restart. Bucket lama baru
boleh dihapus setelah backup di bucket baru terbukti mutakhir (perintah di atas). Setiap kali bucket berganti, catatan
kerja Litestream dipindah ke `/data/old-<waktu>-litestream`; database tidak ikut dipindah.

### Snapshot hilang

Bucket masih berisi file perubahan, tetapi tidak ada salinan penuh untuk memulainya, misalnya karena lifecycle rule.
Server sengaja tidak start. Lihat apa yang tersisa (level 9 = snapshot):

```sh
tool litestream ltx -level all -config /etc/litestream.yml /data/library.db
```

Matikan lifecycle rule-nya. Bila volume lama atau folder `/data/old-*` masih ada, database di sana adalah sumber terbaik.
Bila tidak, backup ini tidak bisa dipulihkan dengan Litestream: simpan isi bucket itu, dan mulai lagi dengan bucket
**baru yang kosong**. Yang tidak terdeteksi: bila yang hilang justru file perubahan **terbaru**, restore berhasil dengan
keadaan yang lebih lama.

## 3. Volume hilang: restore otomatis

Tidak ada yang perlu dilakukan selain menjalankan container dengan volume baru dan env yang sama, lalu memeriksanya:

```sh
run_server
```

```sh
docker logs "$CONTAINER" 2>&1 | grep entrypoint
sql "SELECT count(*) FROM books"
```

Restore yang terputus (SIGTERM atau SIGKILL) aman: Litestream menulis ke `library.db.tmp` dan baru mengganti namanya
setelah lengkap dan lolos pemeriksaan, jadi start berikutnya mengulang dari awal. Database 247 MB siap dalam 6,5 detik
dengan MinIO lokal; dari R2 lebih lama.

**Volume lama yang dipasang kembali** (misalnya setelah server sempat berjalan di volume lain) berisi keadaan lama,
yang akan diunggah sebagai keadaan terbaru. Sebelum menjalankan server dengan volume itu, jalankan `set_aside`; start
berikutnya mengambil keadaan terbaru dari backup:

```sh
set_aside && run_server
```

Tulisan yang hanya ada di volume lama itu, karena belum terunggah, kini tersimpan di `/data/old-<waktu>` dan **tidak**
ikut aktif. Jangan langsung menghapus folder itu: periksa dulu apakah ada isinya yang masih dibutuhkan.

Volume yang masih ada **jangan dihapus** untuk memicu restore: yang belum terunggah hanya ada di sana. Untuk berlatih,
pakai [§4.3](#43-latihan-volume-hilang).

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

Dipakai untuk mundur ke waktu tertentu (misalnya buku terhapus tidak sengaja) atau bila keadaan terbaru di backup ikut
salah. Semua yang ditulis setelah waktu itu hilang dari database yang berjalan.

1. Pilih waktunya, dalam UTC. Hasilnya tidak pernah lebih baru dari itu, tetapi bisa sampai 30 detik lebih lama bila
   waktunya lebih dari 5 menit yang lalu. `-timestamp` **wajib** bila kesalahannya sudah ter-backup: buku terhapus,
   kerusakan, atau database kosong dari [bucket yang salah](#bucket-salah). Tanpa itu hasilnya keadaan terbaru, yaitu
   kesalahan itu sendiri.

   ```sh
   WHEN=2026-01-31T08:15:00Z
   ```

2. Matikan server dan sisihkan **semua** file database. File `-wal` yang tertinggal membuat restore menolak jalan.

   ```sh
   stop_server && set_aside
   ```

3. Restore. Server hanya dijalankan bila restore berhasil. Bila gagal, ganti `WHEN` dan ulangi langkah ini saja;
   **jangan** menjalankan server dulu, karena restore otomatis akan mengambil keadaan terbaru.

   ```sh
   tool litestream restore -config /etc/litestream.yml -integrity-check quick -timestamp "$WHEN" /data/library.db \
     && run_server
   ```

4. Periksa isinya. Backup berlanjut dari keadaan ini; riwayat sebelumnya tetap ada di bucket selama masa simpan backup,
   jadi bila waktunya salah, ulangi dari langkah 1.

   ```sh
   sql "SELECT count(*), max(created_at) FROM books"
   ```

5. Setelah semuanya diperiksa, [hapus folder lama](#menghapus-folder-lama).

`no matching backup files available` berarti `WHEN` lebih tua dari backup tertua. PDF yang sudah dihapus dari `R2_BUCKET`
tidak ikut kembali.

#### Menghapus folder lama

Folder `/data/old-*` bisa berisi satu-satunya salinan tulisan yang belum terunggah. Hapus satu per satu, hanya setelah
pemulihannya selesai diperiksa. Isi `OLD` dengan nama yang ditampilkan `set_aside`:

```sh
docker exec "$CONTAINER" sh -c 'ls -d /data/old-*'
```

```sh
OLD=/data/old-20260131T081500Z
```

```sh
docker exec "$CONTAINER" rm -r "$OLD"
```

### 4.3 Latihan: volume hilang

Latihan ini **menghapus volume**. Pakai volume, container, dan bucket khusus latihan, di terminal baru. Isi `.env.latihan`
seperti `ENV_FILE` production, tetapi dengan `LITESTREAM_BUCKET` (dan sebaiknya `R2_BUCKET`) khusus latihan yang kosong.
Jalankan definisi fungsi di [Persiapan](#persiapan) lebih dulu, lalu:

```sh
CONTAINER=bookshelf-latihan
VOLUME=bookshelf-latihan-data
ENV_FILE=.env.latihan
run_server
```

Tunggu beberapa detik, lalu tulis sesuatu yang bisa dikenali:

```sh
sql "INSERT INTO tags (name) VALUES ('latihan')"
```

Hapus volumenya dan start lagi. Pemeriksaan di awal mencegah volume lain ikut terhapus:

```sh
[ "$VOLUME" = bookshelf-latihan-data ] && stop_server && docker volume rm "$VOLUME" && run_server
```

Log harus memuat `database restored from the replica`, dan query harus menjawab `('latihan',)`:

```sh
docker logs "$CONTAINER" 2>&1 | grep entrypoint
sql "SELECT name FROM tags"
```

Bersihkan, lalu kosongkan bucket latihan dan tutup terminalnya:

```sh
[ "$VOLUME" = bookshelf-latihan-data ] && stop_server && docker volume rm "$VOLUME"
```

## 5. Database korup

Gejala: container terus gagal start dengan `file is not a database` atau `database disk image is malformed`, atau pesan
yang sama muncul di log server yang sedang berjalan. Restart tidak menolong, karena restore otomatis hanya jalan bila `library.db` tidak ada.

1. Sisihkan file yang rusak, lalu start. Backup terbaru dipulihkan otomatis.

   ```sh
   stop_server && set_aside && run_server
   ```

2. Periksa hasilnya. Harus `('ok',)`:

   ```sh
   sql "PRAGMA integrity_check"
   ```

3. Bila kerusakannya sudah ikut ter-backup, langkah 1 berhenti dengan `post-restore integrity check` atau langkah 2 tidak
   `ok`: pakai [§4.2](#42-mengganti-database-production) dengan waktu sebelum kerusakan terjadi.
4. Setelah pulih dan diperiksa, [hapus folder lama](#menghapus-folder-lama).

`integrity_check` tidak menemukan indeks pencarian yang tidak cocok dengan isi tabelnya: periksa itu lewat
[§7](#7-membangun-ulang-indeks-pencarian).

## 6. Volume penuh

Gejala: menulis gagal dengan `database or disk is full (13)`. Server yang sedang berjalan tetap melayani baca dan
`/healthz` tetap 200, tetapi **setelah berhenti ia tidak bisa start lagi**. Jadi jangan restart sebelum ada ruang.

```sh
docker exec "$CONTAINER" df -h /data
docker exec "$CONTAINER" du -ak /data | sort -n | tail -n 8
```

1. Hapus `library.db.tmp` (sisa restore yang terputus) bila ada. Folder `/data/old-*` hanya boleh dihapus bila
   pemulihannya sudah selesai diperiksa ([caranya](#menghapus-folder-lama)). Jangan menghapus `library.db-wal`: isinya data.

   Setelah pindah bucket ada juga `/data/old-<waktu>-litestream`, yang ukurannya bisa mendekati ukuran database. Hapus
   dengan cara yang sama, hanya setelah backup di bucket **baru** terbukti mutakhir ([§2](#2-memantau-backup)).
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
mengunggah sisa perubahan (percobaan baru dihentikan setelah 10 detik). Terlama yang terukur: 21,4 detik, saat koneksi ke
bucket ditolak. Beri waktu **30 detik** sebelum SIGKILL: `docker stop -t 30`, dan di Railway atur draining time
**[AB-039]**.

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

## 9. Mematikan service worker

Service worker membuat aplikasi bisa dibuka tanpa internet. Ia menyimpan berkas aplikasi saja (±2,9 MB terunduh, 5,3 MB di
perangkat), di cache `agam-app-<versi>`. Jawaban `/api`, PDF, dan sampul tidak pernah lewat situ;
buku offline disimpan aplikasi sendiri, di IndexedDB `agam-offline`.

Sejak AB-073 aplikasi dibuka dari salinan di perangkat, dan server diperiksa sesudahnya (D59). Sesudah deploy biasa, juga
rollback ke versi yang punya service worker (AB-050 atau sesudahnya), pengguna jadi melihat versi lama sebentar. Versi baru
sampai tanpa tindakan khusus: diunduh di latar belakang, lalu dipakai sendiri bila halamannya belum disentuh, atau saat
pengguna berpindah halaman (tidak saat membaca atau ada yang belum disimpan). Begitu juga perubahan header tanpa versi baru,
mis. CSP sesudah `R2_ENDPOINT` diganti: berlaku saat aplikasi dibuka berikutnya, atau langsung dengan "muat ulang".

Halaman diambil dari server dulu hanya bila dimuat ulang atau salinannya tidak lengkap. Bila server lalu tidak menjawab dalam
4 detik (10 detik bila aplikasi sendiri yang memuat ulang) atau menjawab 5xx, salinan yang ada tetap dipakai, juga bila tidak lengkap.
Tanpa salinan sama sekali, sesudah sekitar setengah menit tampil "Server belum menjawab" dengan tombol muat ulang (status 504 dari
service worker, bukan dari server). "Muat ulang" pada "Halaman gagal dimuat" dan pada layar pembuka yang programnya tidak
berjalan juga membuang salinan di perangkat, begitu server menjawab: berkas yang rusak di sana lalu diunduh lagi. Selagi versi
baru sedang dipasang, hanya salinan versi yang berjalan yang dibuang.
Versi di server: `curl -s https://<domain>/ | grep agam-build`.

**Bila service worker-nya yang bermasalah, jangan rollback ke versi sebelum AB-050.** Di sana `/sw.js` menjawab 404 dan
`SERVICE_WORKER` tidak dikenal, jadi service worker yang bermasalah tetap terpasang di setiap perangkat. Pakai
`SERVICE_WORKER=off` di versi yang sedang berjalan. Untuk masalah lain pun rollback sejauh itu tidak lagi sampai ke pengguna:
sejak AB-073 perangkat terus membuka salinan yang dimilikinya sampai mendapat `/sw.js` yang baru. Selain itu, bila sudah ada
buku privat, versi sebelum AB-055 memperlihatkannya ke semua orang. Baca dulu
"Kembali ke versi sebelumnya" di `docs/deploy-railway.md`.

Matikan bila berkas aplikasi yang tersimpan sendiri jadi masalah, mis. halaman putih yang hilang di jendela privat:

1. Set `SERVICE_WORKER=off` di service Railway, lalu deploy ulang.
2. `/sw.js` kini berisi pengganti yang menghapus cache aplikasi dan mencabut dirinya. Tiap perangkat mengambilnya saat
   aplikasi dibuka atau halaman dimuat berikutnya; tab yang terbuka tidak dimuat ulang.
3. Periksa: `curl -s https://<domain>/sw.js | grep unregister`.

Kapan `off` berlaku di sebuah perangkat (diukur di Chromium; Safari dan iPhone belum dicoba):

- **Aplikasi dibuka, atau halamannya dimuat ulang, dengan internet:** pengganti itu diambil saat itu juga dan biasanya
  selesai dalam beberapa detik. Di Chromium kadang tertahan selagi service worker lama masih sibuk; lalu selesai paling lama
  sekitar setengah menit setelah aplikasi diam, atau begitu aplikasi dibuka berikutnya. Yang tampil saat itu masih salinan
  di perangkat (sejak AB-073); halaman yang dibuka sesudahnya dari server. Server yang lambat hanya menundanya.
- **Aplikasi yang dibiarkan terbuka:** tidak berubah sampai dibuka lagi atau dimuat ulang. Di ponsel, tutup dulu dari
  pengalih aplikasi: kembali ke aplikasi yang masih terbuka belum tentu memuat halamannya lagi.
- **Dengan tab lain terbuka:** cukup satu tab yang memuat halaman. Cache aplikasi langsung terhapus untuk semua tab. Tab lain
  tetap berjalan, tetapi butuh internet untuk bagian yang belum dimuatnya; browser membuang sisa service worker-nya setelah
  tab-tab lama itu ditutup. Bila tab lama itu dari versi sebelum AB-062 dan sempat tersambung lagi, pendaftarannya bisa
  tertinggal selama `off`. Itu tidak berpengaruh: cache-nya tetap kosong dan ia tidak menjawab permintaan apa pun.
- **Perangkat yang tidak dibuka, atau hanya tanpa internet:** masih memakai yang lama.

Di satu perangkat ini terlihat dari mode pesawat: aplikasi yang dibuka tanpa internet kini gagal dimuat.

Selama mati, aplikasi berjalan seperti biasa tetapi hanya dengan internet. Buku offline dan perubahan yang belum terkirim
tetap ada di perangkat; perubahannya dikirim saat aplikasi dibuka dengan internet. Biarkan mati sampai penyebabnya diperbaiki:
perangkat yang belum dibuka sejak itu masih menyimpan yang lama. Menyalakannya kembali: hapus variabelnya atau isi `on`.
Di perangkat dengan tab yang terbuka sejak sebelum `off`, mode offline baru kembali setelah semua tab lama ditutup dan aplikasi
dibuka lagi dengan internet. Buku offline-nya tetap ada.

## 10. Info PDF untuk buku lama

Setelah deploy pertama yang punya migrasi `0107_pdf_rereads.sql`, server sendiri membaca ulang PDF buku yang sudah ada dan
mengisi penerbit, tahun, nama seri, dan nomor seri yang **kosong** (PRD D49). Satu PDF pada satu waktu, di latar belakang;
aplikasi tetap bisa dipakai, dan upload didahulukan. Tidak ada yang perlu dijalankan. Restart melanjutkan sisanya.

| Log | Arti |
| :--- | :--- |
| `reading the PDFs of old books again` | Mulai; `books` = jumlah yang belum dibaca |
| `an old book has more info from its PDF` | Buku `book_id` terisi; `fields` = kolomnya |
| `the PDF of an old book was not read, trying again later` | Storage bermasalah, berkasnya tidak ada, atau PDF-nya terlalu berat. Semua buku menunggu `wait` (1 menit, berlipat sampai 1 jam) |
| `the PDF of an old book cannot be read, the book stays as it is` | Buku `book_id` dilewati untuk seterusnya: PDF rusak, berpassword, melebihi batas, atau gagal 3 kali. Isi lewat halaman edit |
| `reading the PDFs of old books ended` | `finished=true`: semua selesai; `false`: server berhenti dan sisanya dilanjutkan saat start berikutnya. `read`, `filled`, `skipped` = jumlah buku yang terbaca, terisi, dan dilewati **sejak start itu** |

Selama storage tidak menjawab dengan benar (mati, kuncinya salah, atau bucketnya tidak ada), percobaan tidak dihitung. Bila server
diarahkan ke bucket lain yang **ada tetapi isinya bukan buku-buku ini**, berkasnya dianggap hilang dan buku dilewati setelah 3
percobaan. Log percobaan terakhir memuat dua baris: buku itu dilewati, dan `trying again later` untuk buku-buku berikutnya.

Yang belum dibaca: `SELECT * FROM pdf_rereads` (cara menjalankan SQL: §7). Mendaftarkan ulang buku yang kolomnya masih kosong, mis.
setelah bucketnya diperbaiki, atau untuk buku yang diunggah selama rollback ke versi sebelum AB-054, lalu restart:

```sql
INSERT OR IGNORE INTO pdf_rereads (book_id) SELECT id FROM books
  WHERE coalesce(publisher, '') = '' OR published_year IS NULL OR coalesce(series, '') = '' OR series_index IS NULL;
```

## 11. Belum diuji [AB-039]

- Semua hal di atas terhadap **R2 asli**, terutama restore ke volume kosong dan lamanya.
- Padanan Railway di [Persiapan](#persiapan): `railway ssh`, Start Command `sleep infinity`, `apk add --no-cache sqlite`.
- Draining time 30 detik, dan bahwa deployment lama sudah berhenti sebelum yang baru memakai volume yang sama.
- Memperbesar volume dan peringatan pemakaian volume.
- Peringatan otomatis untuk `level=ERROR` di log.
- `GOMEMLIMIT` dan RAM idle di metrik Railway.
