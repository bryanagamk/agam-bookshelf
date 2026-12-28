# `api/` — OpenAPI contract (AB-002)

The HTTP contract between the Go backend and the React SPA. **Contract-first:** backend handlers,
generated TS types (`web/src/api/schema.ts`) and MSW mocks all derive from this spec.
Conventions (errors, pagination, auth, rate limits, naming): [`docs/api-conventions.md`](../docs/api-conventions.md).

## Layout

```
api/
├── openapi.yaml                 # root (OpenAPI 3.1): info, servers, security, tags, path index
├── paths/                       # one file per domain; keys are path-item names referenced from the root
│   ├── system.yaml              # /healthz
│   ├── auth.yaml                # /api/auth/*
│   ├── users.yaml               # /api/users*
│   ├── books.yaml               # /api/books*, /api/authors, /api/tags, /api/series, /api/publishers, /api/languages (catalog, file, cover, enrich)
│   ├── uploads.yaml             # /api/uploads*
│   ├── progress.yaml            # /api/books/{bookId}/progress
│   ├── shelves.yaml             # /api/shelves*
│   ├── annotations.yaml         # /api/books/{bookId}/annotations*, /api/annotations*, /api/bookmarks*, /api/highlights*, /api/notes*
│   ├── reviews.yaml             # /api/books/{bookId}/reviews*, /api/reviews*
│   └── achievements.yaml        # /api/reading, /api/achievements
├── components/
│   ├── parameters.yaml          # shared params (ids, cursor, limit, q, catalog filters)
│   ├── responses.yaml           # shared error responses (400/401/403/404/409/413/415/422/429/503)
│   ├── schemas/                 # schemas split per domain (+ common.yaml: Id, Timestamp, Error, ErrorCode, UserRef)
│   └── examples/                # named, coherent sample data (feeds the MSW mocks)
├── redocly.yaml                 # lint rules (recommended-strict + project rules)
├── .redocly.lint-ignore.yaml    # 3 reviewed exceptions (healthz has no 4xx; file/cover are 302-only)
└── dist/openapi.bundled.yaml    # GENERATED single-file bundle — do not edit by hand
```

Schema/example names become global component names after bundling (`components.schemas.Book`,
`components.examples.BookDetailCleanArchitecture`), so they must be unique across files.

## Lint, bundle & codegen

Tools are pinned devDependencies of `web/` (`@redocly/cli` 2.98.0, `openapi-typescript` 7.13.0,
`msw` 2.15.0, `yaml` 2.9.1) — no global installs. From the repo root:

| Command | What it does |
| :--- | :--- |
| `pnpm --dir web lint:api` | `redocly lint` — must report 0 errors / 0 warnings (examples are validated against their schemas) |
| `pnpm --dir web bundle:api` | writes `api/dist/openapi.bundled.yaml` |
| `make gen` = `pnpm --dir web gen:api` | bundle → `web/src/api/schema.ts` (openapi-typescript with `--default-non-nullable=false`, so request fields with a spec default stay optional) → `web/src/mocks/handlers.generated.ts` (`web/scripts/gen-msw-handlers.mjs`) |
| `make api-check` = `pnpm --dir web check:api` | lint + gen, then fails if `api/dist`, `web/src/api` or `handlers.generated.ts` differ from git. Part of `make lint` and the `ci-web` job |

Workflow for a contract change: edit your domain files → `make gen` → commit the spec **and** the
regenerated `api/dist/openapi.bundled.yaml`, `web/src/api/schema.ts`,
`web/src/mocks/handlers.generated.ts` in the same PR. Never edit generated files by hand.
(Without pnpm: `npx -y @redocly/cli@2.98.0 lint --config api/redocly.yaml` works too.)

### Generated TypeScript types

`web/src/api/schema.ts` exports `paths`, `operations` and `components`; use e.g.
`components['schemas']['Book']` or `operations['listBooks']['responses'][200]`.
`web/src/api/schema.test.ts` holds type-level tests (optional defaulted fields; `ProgressUpdate` is a real union).
The typed API client itself is AB-010 (FE-1).

### MSW mocks (`web/src/mocks/`)

| File | Role |
| :--- | :--- |
| `handlers.generated.ts` | GENERATED data: every operation with all documented responses, headers and named examples |
| `handlers.ts` | builds one MSW handler per operation (each response carries `x-mock-operation: <operationId>`) + an override layer: mock session (`logout` → `getMe` 401 until `login`) and `getBookFile` / `getBookCover` → 302 to the sample assets. Overrides step aside whenever a selector is present |
| `browser.ts` / `node.ts` | `setupWorker(...)` for `VITE_USE_MOCK=1` (wired into the app by AB-010) / `setupServer(...)` for Vitest |
| `handlers.test.ts` | asserts every `operationId` in the bundle has a handler, that it answers its default status and that the right handler answered (`x-mock-operation`); smoke tests |
| `public/` (`web/src/mocks/public/`) | **dev-only** static files served by the Vite dev server (`mockPublic` plugin in `vite.config.ts`), never copied into `web/dist/app`: `mockServiceWorker.js` (`msw init`, `msw.workerDirectory`) and `mock-assets/sample.pdf` (copy of `testdata/pdf/text-with-metadata.pdf`) + `mock-assets/cover.jpg` |

Default response = `201` if documented, else the lowest 2xx/3xx, with the first example. Pick
another scenario per request with header `x-mock-status: 404` / `x-mock-example: <name>` (or query
`?__mock_status=` / `?__mock_example=`), e.g. `completeUpload` + `x-mock-example: skippedDuplicate`.
Handlers match any origin (`*/api/...`) and are registered by segment specificity (static segment before parameter, left to right). Examples ignore path ids and request bodies; the sample PDF is not page-accurate for the sample books.

## Ownership rule

| File(s) | Owner track |
| :--- | :--- |
| `paths/{auth,users,progress,annotations,reviews,system}.yaml`, `components/{schemas,examples}/{users,progress,annotations,reviews,system}.yaml` | BE-1 |
| `paths/{books,uploads,achievements}.yaml`, `components/{schemas,examples}/{books,uploads,achievements}.yaml` | BE-2 |
| `paths/shelves.yaml`, `components/schemas/shelves.yaml` | OPS |
| `openapi.yaml`, `components/parameters.yaml`, `components/responses.yaml`, `components/schemas/common.yaml`, `redocly.yaml`, `.redocly.lint-ignore.yaml` | shared |

* Each track edits **only its own domain files**.
* Any change to a shared file or another track's file — and any breaking change — needs the
  **`contract-change`** PR label (auto-merge disabled, human approval required).
* Adding a new path requires one line in `openapi.yaml` → `contract-change`.

## Endpoint → operationId checklist

Every endpoint named in tickets AB-004 and AB-013…AB-023. `A` = `x-required-role: admin`.

| Ticket | Method & path | operationId | Notes |
| :--- | :--- | :--- | :--- |
| AB-004 | `GET /healthz` | `getHealth` | public, 200/503 |
| AB-013 | `POST /api/auth/login` | `login` | public, 429 lock |
| AB-013 | `POST /api/auth/logout` | `logout` | public, idempotent |
| AB-013 | `GET /api/auth/me` | `getMe` | |
| AB-013 | `PATCH /api/auth/me/password` | `changeMyPassword` | revokes other sessions, 429 lock |
| AB-014 | `PATCH /api/auth/me` | `updateMe` | display name |
| AB-014 | `GET /api/users` | `listUsers` | A |
| AB-014 | `POST /api/users` | `createUser` | A |
| AB-014 | `GET /api/users/{userId}` | `getUser` | A |
| AB-014 | `PATCH /api/users/{userId}` | `updateUser` | A, role + display name, `last_admin` |
| AB-014 | `DELETE /api/users/{userId}` | `deleteUser` | A, cascade incl. public annotations |
| AB-014 | `POST /api/users/{userId}/reset-password` | `resetUserPassword` | A, revokes sessions |
| AB-015 | `GET /api/books/{bookId}` | `getBook` | detail + my progress |
| AB-015 | `PATCH /api/books/{bookId}` | `updateBook` | A |
| AB-015 | `PUT /api/books/{bookId}/cover` | `replaceBookCover` | A, `image/jpeg` ≤ 2 MB |
| AB-015 | `GET /api/books/{bookId}/delete-impact` | `getBookDeleteImpact` | A |
| AB-015 | `DELETE /api/books/{bookId}` | `deleteBook` | A, cascade |
| AB-015 | `GET /api/books/{bookId}/enrich` | `enrichBook` | A, Fetch Info, `missing_query` |
| AB-016 | `POST /api/uploads` | `createUpload` | A, 30/min |
| AB-016 | `POST /api/uploads/{uploadId}/complete` | `completeUpload` | A, `created` / `skipped_duplicate`, `password_protected`, `pdf_too_complex` |
| AB-017 | `GET /api/books` | `listBooks` | q, sort, min_rating, language, tag, author, publisher, series, uploaded_by_me, cursor, limit |
| AB-017 | `GET /api/books/continue-reading` | `listContinueReading` | |
| AB-017 | `GET /api/authors` | `listAuthors` | |
| AB-017 | `GET /api/tags` | `listTags` | |
| AB-017 | `GET /api/series` | `listSeries` | |
| AB-018 | `GET /api/books/{bookId}/file` | `getBookFile` | 302, `disposition=inline\|attachment` |
| AB-018 | `GET /api/books/{bookId}/cover` | `getBookCover` | 302 + `Cache-Control` |
| AB-019 | `GET /api/books/{bookId}/progress` | `getProgress` | |
| AB-019 | `PUT /api/books/{bookId}/progress` | `putProgress` | LWW |
| AB-019 | `POST /api/books/{bookId}/progress` | `postProgressBeacon` | sendBeacon, 204 |
| AB-020 | `GET /api/shelves` | `listShelves` | own + others' public |
| AB-020 | `POST /api/shelves` | `createShelf` | |
| AB-020 | `GET /api/shelves/{shelfId}` | `getShelf` | |
| AB-020 | `PATCH /api/shelves/{shelfId}` | `updateShelf` | owner only |
| AB-020 | `DELETE /api/shelves/{shelfId}` | `deleteShelf` | owner only |
| AB-020 | `GET /api/shelves/{shelfId}/books` | `listShelfBooks` | catalog query |
| AB-020 | `POST /api/shelves/{shelfId}/books/{bookId}` | `addBookToShelf` | idempotent |
| AB-020 | `DELETE /api/shelves/{shelfId}/books/{bookId}` | `removeBookFromShelf` | idempotent |
| AB-021 | `GET /api/books/{bookId}/annotations` | `getBookAnnotations` | one-request bundle |
| AB-021 | `POST /api/bookmarks` | `createBookmark` | idempotent upsert (toggle) |
| AB-021 | `GET /api/bookmarks/{bookmarkId}` | `getBookmark` | |
| AB-021 | `PATCH /api/bookmarks/{bookmarkId}` | `updateBookmark` | label |
| AB-021 | `DELETE /api/bookmarks/{bookmarkId}` | `deleteBookmark` | |
| AB-021 | `POST /api/highlights` | `createHighlight` | |
| AB-021 | `GET /api/highlights/{highlightId}` | `getHighlight` | |
| AB-021 | `PATCH /api/highlights/{highlightId}` | `updateHighlight` | colour, is_public |
| AB-021 | `DELETE /api/highlights/{highlightId}` | `deleteHighlight` | + AB-022 admin moderation |
| AB-021 | `POST /api/notes` | `createNote` | page note or highlight note |
| AB-021 | `GET /api/notes/{noteId}` | `getNote` | |
| AB-021 | `PATCH /api/notes/{noteId}` | `updateNote` | |
| AB-021 | `DELETE /api/notes/{noteId}` | `deleteNote` | + AB-022 admin moderation |
| AB-022 | `GET /api/books/{bookId}/annotations/public` | `listPublicAnnotations` | owner `display_name` |
| AB-022 | admin `DELETE` of public annotations | `deleteHighlight`, `deleteNote` | `x-moderation`, audit log |
| AB-023 | `GET /api/annotations` | `searchAnnotations` | q, book, color, type, cursor, limit |
| AB-035 | `GET /api/annotations/books` | `listAnnotatedBooks` | books with counts, not paginated |
| AB-023 | `GET /api/books/{bookId}/annotations/export` | `exportBookAnnotations` | `text/markdown` |
| AB-023 | `POST /api/annotations/import?dry_run=true\|false` | `importAnnotations` | preview / save, 413, 422, 429 |
| AB-049 | `GET /api/users/{userId}/reading` | `listUserReading` | A, opened books + progress of that user, last read first |
| AB-049 | `GET /api/users/{userId}/shelves` | `listUserShelves` | A, also private ones |
| AB-049 | `GET /api/users/{userId}/shelves/{shelfId}/books` | `listUserShelfBooks` | A, + progress of that user |
| AB-049 | `GET /api/users/{userId}/annotations/books` | `listUserAnnotatedBooks` | A, books with counts, not paginated |
| AB-049 | `GET /api/users/{userId}/books/{bookId}/annotations` | `getUserBookAnnotations` | A, bundle, also private ones |
| AB-046 | `GET /api/books/{bookId}/reviews` | `listBookReviews` | + summary and own review |
| AB-046 | `PUT /api/books/{bookId}/reviews/mine` | `saveMyReview` | upsert, 403 for admins |
| AB-046 | `DELETE /api/reviews/{reviewId}` | `deleteReview` | `x-moderation`, audit log |
| AB-059 | `GET /api/series/continue` | `listContinueSeries` | "Lanjutkan seri", with the next book |
| AB-060 | `POST /api/reading` | `recordReading` | pages read per day, never 404 |
| AB-060 | `GET /api/achievements` | `getAchievements` | streak, goal, badges, book to celebrate |
| AB-060 | `PATCH /api/achievements` | `updateAchievements` | goal, celebrations shown |

Total: **78 operations**. Ticket paths use `{id}`; the spec uses descriptive names (`{bookId}`,
`{shelfId}`, …) — the URLs are identical.

## Sample dataset (shared by all examples / MSW seed)

Current user in examples is **Budi** unless the operation is admin-only.

| Users | |
| :--- | :--- |
| 1 | `admin@example.com`, "Admin", admin |
| 2 | `budi@example.com`, "Budi", reader |
| 3 | `siti@example.com`, "Siti Rahma", reader, `password_change_suggested: true` |

| Book | Title | Author | Pages | Notes |
| :-: | :--- | :--- | :-: | :--- |
| 1 | Clean Architecture | Robert C. Martin | 432 | sha `9f86d081…0a08` (= testdata/annotations), Budi reading p.120 (27.78 %) |
| 2 | Bumi Manusia | Pramoedya Ananta Toer | 535 | series Tetralogi Buru #1 |
| 3 | Anak Semua Bangsa | Pramoedya Ananta Toer | 539 | series #2, **no cover** (`cover_url: null`) |
| 4 | Laskar Pelangi | Andrea Hirata | 529 | Budi finished |
| 5 | Filosofi Teras | Henry Manampiring | 346 | newest |
| 6 | Sang Pemimpi | Andrea Hirata | 292 | created by the `completeUpload` example |

Annotations on book 1 — Budi: bookmarks 1 (p.20 "Mulai bab 3"), 2 (p.88); highlights 10 (p.12
yellow, **public**, note 20), 11 (p.45 green, private); page note 21 (p.15, private).
Siti (public): highlight 12 (p.30 blue, note 22), page note 23 (p.60).
Shelves: 1 "Favorit" (Budi, public: books 1, 4), 2 "Untuk dibaca" (Budi, private: 2, 3),
3 "Sastra Indonesia" (Siti, public: 2, 3, 4). Upload session id `0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a90`.
