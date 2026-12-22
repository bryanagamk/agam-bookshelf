---
agam_annotations: 1
book_title: "<script>alert('judul')</script>"
book_sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
exported_by: "<img src=x onerror=alert('nama')>"
exported_at: "2026-12-22T10:00:00Z"
---

# <script>alert('h1')</script> — teks di luar agam:* diabaikan

## Halaman 12

> <script>alert('quote')</script>
<!-- agam:highlight {"page":12,"color":"yellow","rects":[[0.12,0.34,0.70,0.02]]} -->

## Halaman 13

> Kutipan aman, tetapi note-nya berbahaya.
<!-- agam:highlight {"page":13,"color":"yellow","rects":[[0.12,0.34,0.70,0.02]]} -->

**Note:** <img src=x onerror="alert('note')">

## Halaman 14

<!-- agam:note {"page":14} -->
[klik di sini](JaVaScRiPt:alert('link'))

## Halaman 15

<!-- agam:note {"page":15} -->
<iframe src="https://evil.example"></iframe>

## Halaman 16

<!-- agam:note {"page":16} --><script>alert('setelah komentar')</script>
Isi note.

## Halaman 17

> Mencoba keluar dari komentar lewat string JSON.
<!-- agam:highlight {"page":17,"color":"yellow\" --><script>alert(1)</script>","rects":[[0.1,0.1,0.1,0.1]]} -->

## Halaman 18

> Contoh kode: &lt;script&gt;alert(1)&lt;/script&gt; ditulis sebagai teks.
<!-- agam:highlight {"page":18,"color":"green","rects":[[0.1,0.5,0.6,0.02]]} -->

## Halaman 19

> Rect berupa string.
<!-- agam:highlight {"page":19,"color":"yellow","rects":"<script>alert(1)</script>"} -->

## Halaman 21

<!-- agam:note {"page":21,"__proto__":{"is_admin":true},"user_id":1} -->
Kunci JSON tak dikenal diabaikan; note ini tetap milik pengimpor dan privat.

## Halaman 22

<!-- agam:note {"page":22} -->
![gambar](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)

## Bookmarks

- Halaman 20 — <b onmouseover="alert(1)">label</b> <!-- agam:bookmark {"page":20} -->
