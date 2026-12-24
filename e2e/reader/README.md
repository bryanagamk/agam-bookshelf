# Pemeriksaan reader

Pemeriksaan mendalam di browser sungguhan yang dijalankan dengan tangan, bukan oleh CI. Alur utamanya
sudah diuji otomatis oleh `make e2e` (lihat [`../README.md`](../README.md)); skrip di sini memeriksa
yang lebih rinci, mis. posisi highlight di berbagai putaran, laju permintaan, dan 1.000 highlight.
Melanjutkan di perangkat lain, membaca luring, dan moderasi admin sudah ada di `make e2e`.

```sh
pnpm --dir e2e install && pnpm --dir e2e exec playwright install --only-shell chromium
pnpm --dir web dev                                        # terminal lain
node e2e/reader/highlight.mjs http://127.0.0.1:5173
USER_A=surel:sandi USER_B=surel:sandi node e2e/reader/progress.mjs http://localhost:8080 1
USER_A=surel:sandi USER_B=surel:sandi node e2e/reader/annotations.mjs http://localhost:8080 1
ADMIN=surel:sandi USER_B=surel:sandi node e2e/reader/public-layer.mjs http://localhost:8080 1
USER_A=surel:sandi USER_B=surel:sandi node e2e/reader/all-annotations.mjs http://localhost:8080 1
```

- `highlight.mjs` (AB-032): ujung kotak dibanding posisi kata yang sebenarnya, untuk beberapa jarak
  baris, putaran, dan ukuran layar; seret mouse tidak pernah kosong; fokus keyboard terlihat.
- `progress.mjs` (AB-031): pindah perangkat, laju permintaan, tab ditutup, luring, ganti akun.
  Perlu server Go dengan buku berkas asli; alamatnya harus sama dengan `APP_BASE_URL`. Bukunya
  minimal 200 halaman, belum dibaca kedua akun, dan tidak terunduh seluruhnya saat dibuka: lebih
  dari 256 KB dan objek halamannya berkumpul, seperti PDF buatan ReportLab. PDF gabungan pypdf
  tidak cocok. Skrip berhenti dengan alasannya bila bukunya tidak memenuhi syarat.
- `annotations.mjs` (AB-033): highlight, catatan, dan bookmark di dua perangkat, luring, sebagian
  gagal, sesi habis, papan ketik ponsel (disimulasikan), dan 1.000 highlight. Server seperti di atas;
  bukunya minimal 10 halaman berteks dan kedua akun belum punya anotasi di sana.
- `public-layer.mjs` (AB-034): anotasi publik awalnya mati, hanya bisa dibaca, dihapus oleh admin,
  dan hilang setelah ditarik pemiliknya. Syaratnya sama; `USER_B` bukan admin.
- `all-annotations.mjs` (AB-035): ringkasan per buku, anotasi satu buku, pencarian, tautan ke reader, lalu export dan import ke akun
  lain. Syaratnya sama dengan `annotations.mjs`, dan `file_sha256` bukunya harus benar.
- `sample-pdf.mjs` membuat PDF yang letak setiap katanya diketahui, tanpa dependensi.

Hanya Chromium. Safari iPhone dan ponsel asli tetap perlu diuji dengan tangan.
