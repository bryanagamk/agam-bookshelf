# `web/`: SPA Agam Bookshelf

Vite + React + TypeScript + Tailwind, React Router, TanStack Query.

| Perintah (dari root repo) | Fungsi |
| :--- | :--- |
| `pnpm --dir web dev:mock` | Dev server tanpa backend; `/api` dijawab MSW (`VITE_USE_MOCK=1`) |
| `make dev` | Dev server + server Go |
| `pnpm --dir web check:bundle` | Build produksi + rincian ukuran bundle per halaman |

## Mock

User bawaan adalah Budi (reader). Buka `/?mock_user=admin` untuk menjadi admin di tab itu, dan
`/?mock_user=budi` untuk kembali. Skenario lain (error, contoh bernama) dipilih per request dengan
header `x-mock-status` / `x-mock-example`, lihat [`api/README.md`](../api/README.md).
Contoh semua komponen dasar ada di `/_komponen` (hanya dev).

## Menambah halaman

Setiap fitur mengekspor route dari `src/features/<fitur>/routes.tsx`; `src/app/routes.tsx` hanya
merangkainya. Halaman di-lazy-load dan mengekspor `Component`:

```tsx
export const shelvesRoutes: RouteObject[] = [
  { path: 'shelves', lazy: () => import('./ShelvesPage') },
]
```

**Reader (FE-2):** ganti satu baris `export` di `src/app/reader-routes.ts` menjadi
`export { readerRoutes } from '@/features/reader/routes'`. Route itu layar penuh, di luar `AppShell`.

## Memanggil API

```ts
useQuery({
  queryKey: ['books', id],
  queryFn: ({ signal }) =>
    unwrap(api.GET('/api/books/{bookId}', { params: { path: { bookId: id } }, signal })),
})
```

`unwrap` melempar `ApiError`; bercabanglah pada `error.code` dan tampilkan `errorMessage(error)`.
401 dengan `code: unauthorized` otomatis mengarah ke `/login?next=…`. 401 lain (mis.
`invalid_credentials`) tidak. Setelah login, tujuan yang aman dibaca dengan `returnPath()`.

## Tema

Warna memakai token (`bg-surface`, `text-muted`, `border-line`, `bg-accent`, …) yang berganti
sendiri antara terang dan gelap. Preferensi tersimpan di `localStorage['agam.theme']`;
`public/theme-init.js` memasangnya sebelum render pertama. Tema reader (Light/Sepia/Dark) terpisah:
jangan memakai key itu atau mengubah `data-theme` di `<html>`.

## Batas bundle

`vite build` **gagal** bila kerangka + salah satu halaman (selain reader) mencapai 200 KB gzip, atau
bila MSW, data mock, atau `src/app/dev` ikut ter-bundle (`scripts/bundle-budget.ts`).
