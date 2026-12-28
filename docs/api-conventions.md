# API Conventions — Agam Bookshelf

> Normative companion to [`api/openapi.yaml`](../api/openapi.yaml) (AB-002). If this document and the
> spec disagree, **the spec wins** and this document must be fixed in the same PR.
> Sources: [`docs/prd.md`](./prd.md) v2.1, [`docs/implementation-plan.md`](./implementation-plan.md).

## 1. Scope

* Every JSON endpoint lives under **`/api`**. The only root-level JSON endpoint is **`GET /healthz`**.
* **OPDS is not part of the JSON contract.** `/opds` (AB-036) serves OPDS 1.2 Atom XML
  (`application/atom+xml;profile=opds-catalog`), authenticated with **HTTP Basic Auth** (same
  email/password as the web login, `401` + `WWW-Authenticate: Basic realm="Agam Bookshelf"` on failure).
  E-readers have no session cookie, so acquisition/cover links live under `/opds/…` (Basic Auth) and
  behave like `getBookFile` (302 to a presigned GET). Annotations are not exposed via OPDS.
  It is specified in AB-036, not in OpenAPI.
* Everything else (SPA assets) is served by the Go binary via `go:embed`; unknown non-`/api` paths fall
  back to `index.html`. Unknown `/api/*` paths return the JSON `404 not_found` envelope.

## 2. Naming & formats

| Topic | Rule |
| :--- | :--- |
| JSON keys | `snake_case` (request and response). |
| URL paths | lower-case, kebab-case segments (`/delete-impact`, `/continue-reading`, `/reset-password`). Plural collections (`/api/books`, `/api/highlights`). |
| Path params | descriptive camelCase in the spec (`{bookId}`, `{shelfId}`, …). Ids are positive int64 (SQLite rowids); only upload ids are UUIDs. Non-numeric id → `404`. |
| Query params | `snake_case` (`dry_run`, `cursor`, `limit`). Booleans are `true`/`false`. |
| operationId | camelCase verb-first, unique (`listBooks`, `getBook`, `updateBook`, `deleteBook`). Lint-enforced. Phase 2 uses it to name TS helpers and MSW handlers. |
| Timestamps | RFC 3339, **UTC with `Z`**, second precision: `2026-12-22T10:00:00Z`. |
| Booleans | real JSON booleans (`is_public: true`), never `0/1`. |
| Absent values | Response fields are **always present**; "no value" is `null` (e.g. `cover_url`, `progress`, `published_year`) or `""` where the DB column is `TEXT DEFAULT ''` (`isbn`, `publisher`, `description`, `label`). **Exception:** `series` is `TEXT DEFAULT ''` in the DB but the server normalises `''` → `null` in responses (requests may send `null` or `""` to clear it). Request bodies reject unknown fields (`additionalProperties: false`). |
| Text | UTF-8. Server trims surrounding whitespace on names (`display_name`, shelf `name`, author/tag names). Length limits count Unicode code points. |
| Enums | lower-case snake_case strings (`skipped_duplicate`, `page_note`). |
| Content types | `application/json; charset=utf-8` unless stated: cover upload `image/jpeg`; export `text/markdown; charset=utf-8`; import body `text/markdown` or `text/plain`; progress beacon also accepts `text/plain`. |
| Success codes | `200` read/update with body, `201` create (with `Location` where meaningful), `204` no body (delete, logout, password change, shelf membership, beacon), `302` file/cover redirects. |

## 3. Errors

Every non-2xx/3xx response from `/api` uses one envelope:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Beberapa field tidak valid.",
    "details": { "fields": { "page": "harus antara 1 dan 432" } }
  }
}
```

* `code` — machine code from the table below (schema `ErrorCode`). **Clients switch on `code`, never on `message`.**
* `message` — human text in Indonesian, safe to show in the UI.
* `details` — optional object, shape depends on `code`.

| HTTP | `code` | When | `details` |
| :---: | :--- | :--- | :--- |
| 400 | `bad_request` | Unparsable JSON, wrong param type, malformed/mismatched `cursor`, cover body that did not arrive completely (`replaceBookCover`). | — |
| 401 | `unauthorized` | No/expired/revoked session. **FE interceptor redirects to login only on this code.** | — |
| 401 | `invalid_credentials` | `login`: wrong email or password. | — |
| 403 | `forbidden` | Missing role (`x-required-role`), or not the owner (e.g. a contributor editing a book of somebody else, editing another user's public highlight, modifying another user's public shelf), a contributor changing `download_allowed`, or a non-admin downloading a book without `download_allowed`. | — |
| 403 | `origin_mismatch` | Mutating request (`POST/PUT/PATCH/DELETE`) whose `Origin` ≠ `APP_BASE_URL` (AB-037), see §5. | — |
| 404 | `not_found` | Missing resource **or not visible to the caller** (others' private books/annotations/shelves). Never leaks existence. Also expired/consumed upload sessions. | — |
| 409 | `duplicate` | Unique constraint: user email, shelf name per owner, second note on a highlight. | `{field, existing_note_id?}` |
| 409 | `last_admin` | Deleting/demoting the last admin. | — |
| 409 | `upload_incomplete` | `completeUpload` before the PDF object exists in R2, or the PDF was uploaded again while it was being processed. Retryable: call `completeUpload` again. | — |
| 410 | `not_found` | `createHighlight`, `createNote`, `createBookmark`: the annotation of this `Idempotency-Key` was deleted; nothing was created (§7). | — |
| 413 | `payload_too_large` | Upload > `MAX_UPLOAD_MB`, cover > 2 MB, import > 5 MB, JSON body > limit. | `{max_bytes}` |
| 415 | `unsupported_media_type` | Wrong `Content-Type` (JSON bodies need `application/json`). `replaceBookCover`: also content that is not an intact JPEG or has more than 1.5 million pixels. | — |
| 422 | `validation_failed` | Schema/semantic validation (ranges, enums, lengths, `page > page_count`, rect off-page, unsafe note content, wrong current password). | `{fields: {<field>: <message>}, reason_code?}` — `reason_code` (`invalid_rects`, `unsafe_content`) reuses the import vocabulary where applicable |
| 422 | `password_protected` | `completeUpload`: PDF needs a *user* password (owner-password-only PDFs are accepted). | — |
| 422 | `invalid_pdf` | `completeUpload`: magic bytes not `%PDF-` or unreadable PDF. | — |
| 422 | `pdf_too_complex` | `completeUpload`: more objects or pages than the server can process, or 3 attempts ran into the time or memory limit (the earlier ones answer `5xx`). Permanent, unlike a `5xx`. | — |
| 422 | `duplicate_hidden` | `completeUpload`: the file is that of a private book which the caller may not see. The answer does not tell which. | — |
| 422 | `missing_query` | `enrichBook`: neither a valid ISBN nor a usable title to search for. | — |
| 422 | `sha_mismatch` | `importAnnotations`: no book in the collection has the file's `book_sha256`. | `{book_sha256}` |
| 422 | `unsupported_format_version` | `importAnnotations`: `agam_annotations` ≠ 1. | `{found, supported: [1]}` |
| 422 | `invalid_format` | `importAnnotations`: missing/invalid front-matter, invalid UTF-8, missing `book_sha256`. | `{line?}` |
| 429 | `rate_limited` | See §6. Always with `Retry-After` header. | `{retry_after_seconds}` |
| 502 | `upstream_error` | `enrichBook`: every active metadata provider failed/timed out. | — |
| 503 | `server_busy` | `login`, `changeMyPassword`, `createUser`, `resetUserPassword`, `acceptInvitation`: too many password checks are waiting (see §6). Nothing was checked or changed and no failure is counted. Always with `Retry-After` header. | `{retry_after_seconds}` |
| 500 | `internal_error` | Unexpected server error (logged with request id; message is generic). | — |

`/healthz` is the exception: it always returns the `Health` object (`200` or `503`).

Per-item import failures are **not** HTTP errors: they appear in the `200` import report with
`reason_code` (`ImportItemReason`, see `testdata/annotations/README.md`).

## 4. Pagination

Cursor (keyset) pagination for unbounded collections: `listBooks`, `listShelfBooks`, `listAuthors`,
`listTags`, `listSeries`, `listPublishers`, `listLanguages`, `listBookReviews`, `listUsers`,
`listUserReading`, `listUserShelfBooks`, `searchAnnotations`.

* Request: `?cursor=<opaque>&limit=<n>`; `limit` default **24**, min 1, max **100** (out of range → `422`).
* Response: `{"items": [...], "next_cursor": "<opaque>" | null}`; `null` = last page.
* Cursors are opaque (base64url of the sort key + id) and only valid with the same filters/sort; a bad
  cursor → `400 bad_request`. Pagination must be stable (no duplicates or gaps) — tie-break on `id`.
* Small bounded collections return `{"items": [...]}` without `next_cursor`: `listContinueReading`
  and `listContinueSeries` (`limit` ≤ 24), `listShelves`, `listAnnotatedBooks`, `listUserShelves`, `listUserAnnotatedBooks`,
  `listInvitations`. Per-book bundles (`getBookAnnotations`, `getUserBookAnnotations`, `listPublicAnnotations`)
  return all items for the book in one object.

## 5. Authentication, authorization & CSRF

* **Session cookie** `ab_session`: opaque random token; DB stores only its hash (`sessions.id`).
  Attributes `HttpOnly; Secure (prod); SameSite=Lax; Path=/`. **7-day sliding** expiry: authenticated
  requests extend `expires_at`, throttled to **at most once per hour** per session. **Normative:** on
  every response where the server extends `expires_at` it MUST re-send
  `Set-Cookie: ab_session=<same token>; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Lax`
  (same token, refreshed `Max-Age`), so the browser cookie never expires before the server session.
  Changing your password revokes your *other* sessions; an admin reset revokes *all*
  of that user's sessions; deleting a user deletes their sessions.
* OpenAPI: `securitySchemes.cookieAuth` (apiKey in cookie). Global default; public operations
  (`login`, `logout`, `getHealth`, `checkInvitation`, `acceptInvitation`) declare `security: []`.
* **Roles:** `admin`, `contributor`, `reader`; each may do what the next one may do. Admin-only operations carry the vendor extension
  **`x-required-role: admin`** and document `403`. Middleware: `auth.RequireRole("admin")` (AB-004).
  Uploading and changing books is `x-required-role: contributor`. Contributors may only change the
  books they uploaded (`books.uploaded_by`), others → `403`; `BookDetail.can_edit` tells clients.
* **Ownership:** users only read/modify their own progress, shelves and annotations.
  * Other users' **private** annotations and shelves are invisible → `404`.
  * Other users' **public annotations** are readable **only through `listPublicAnnotations`**.
    By-id reads (`getHighlight`, `getNote`) return `404` for anything that is not the caller's own.
    Mutations of another user's public highlight/note (`PATCH`, `DELETE` by a reader) → `403 forbidden`.
  * `createNote` with the `highlight_id` of another user's **public** highlight → `403 forbidden`;
    of another user's **private** highlight or a nonexistent id → `404 not_found`.
  * Other users' **public shelves** are readable (`getShelf`, `listShelfBooks`); mutating them → `403`.
  * Admin moderation: admins may `DELETE` other users' **public** highlights/notes (`deleteHighlight`,
    `deleteNote`, marked `x-moderation`); this is audit-logged. Admins cannot edit them.
    The same holds for reviews (`deleteReview`).
  * Admins **read** everything of one user, also what is private (PRD D43), only through the `GET`
    operations below `/api/users/{userId}/`: `listUserReading`, `listUserShelves`,
    `listUserShelfBooks`, `listUserAnnotatedBooks`, `getUserBookAnnotations`. They change nothing.
    Progress in their answers is that of the user in the path (`UserBook`), never that of the admin.
    All other operations treat admins as above: private shelves and annotations of others are `404`.
* **Dev stub (AB-004):** builds with tag `dev` accept `X-Dev-User: <id>:<role>` instead of the cookie.
  Not part of the contract; absent in production builds.
* **CSRF:** `SameSite=Lax` + `Origin` check on every mutating request (must equal `APP_BASE_URL`,
  else `403 origin_mismatch`). No CSRF token. `sendBeacon` requests carry `Origin` and are checked too.
  Without `Origin`, a request with `Sec-Fetch-Site` (so from a browser) is refused; one without both
  (curl, scripts) is accepted, except `text/plain` progress, which always needs `Origin`.

## 6. Rate limits

Declared on operations as `x-rate-limit: {bucket, limit, window_seconds, key}` and documented with
`429` + `Retry-After` (seconds).

| Bucket | Operations | Limit |
| :--- | :--- | :--- |
| `login_failures` | `login` | 5 **failed** attempts per client IP (IPv6: per /64 network) → locked 15 min (all attempts get `429` while locked). |
| `password_change_failures` | `changeMyPassword` | 5 **wrong current passwords** per user, over all sessions → password change locked 15 min (valid requests get `429` while locked). The user stays logged in and `login` is not locked. A successful change resets the count. |
| `uploads` | `createUpload`, `completeUpload` (shared bucket) | 30 requests / minute / user. Each file costs **2 requests** (init + complete) → ≈ 15 files/min. AB-027 must honour `Retry-After` on `429` (pause the queue and resume) rather than failing files. |
| `import` | `importAnnotations` (dry-run and real) | 30 requests / minute / user. |

**Password checks** run one at a time (they need much memory). At most 40 run or wait on the whole server,
about 2 seconds of work; more are refused at once with `503 server_busy` + `Retry-After`. The same goes for
more than 100 attempts at once of one login client or of one user changing the password. This is overload, not a
limit per client, so it is not a `429` and never counts towards a lock. `/opds` answers `503` as plain text.

**Client IP** (login lock key) = the **right-most** entry of `X-Forwarded-For`, i.e. the address
appended by the trusted Railway edge proxy. Never use the left-most entry (client-controlled, trivially
spoofed). If the header is absent (local dev), fall back to the TCP peer address. **AB-013 must include a
test** proving that a client sending a forged `X-Forwarded-For: 1.2.3.4, …` prefix still hits the same
lock bucket (i.e. spoofing cannot bypass the 5-failure lock). IPv6 addresses are counted by their /64
network: one client usually has a whole /64 and could otherwise use a new address for every guess.

## 7. Domain rules encoded in the contract

| Rule | Where |
| :--- | :--- |
| Highlight colour ∈ `yellow, green, blue, red`; `createHighlight` defaults to `yellow` when `color` is omitted (`HighlightCreate.color`); the shared `HighlightColor` enum and the search filter have no default | `HighlightColor`, `HighlightCreate` |
| `rects` = 1–200 arrays of exactly 4 numbers `[x, y, w, h]`, each 0–1, normalised to the page, origin top-left, and on-page: `x + w ≤ 1`, `y + h ≤ 1` (tolerance 1e-6; server-checked → `422 validation_failed`, `details.reason_code: invalid_rects`) | `Rect`, `Rects` |
| `page` ≥ 1 and ≤ book `page_count` (server-checked, `422`) | `Page`, `ProgressUpdate` |
| `percentage` 0–100; `status` ∈ `unread, reading, finished` | `Percentage`, `ReadingStatus` |
| Progress write = `client_updated_at` + (`page` & `percentage`) and/or `status`; omitted fields keep stored values. Status auto-derivation (≥ 99 % → `finished`, > 0 → `reading`), manual override when `status` is sent, `finished` never auto-downgraded | `ProgressUpdate` |
| "Never opened": `Book.progress = null`; `getProgress` → `200` default object `{page: 1, percentage: 0, status: unread, client_updated_at: null, updated_at: null}` (same shape as a stored row) | `ReadingProgress` |
| Progress last-write-wins on `client_updated_at`; stale write → `200 applied:false`. A `client_updated_at` more than 1 minute ahead of the server clock is replaced by the server time; up to 1 minute ahead it is used as sent | `putProgress` |
| Note body 1–10 000 chars; max one note per highlight (`409 duplicate`); highlight notes inherit visibility | `NoteBody`, `NoteCreate` |
| Note body link rule: Markdown link/image destinations must start with `http:`, `https:`, `mailto:` or `#` — schemeless/relative links and other schemes (`javascript:`, `data:` …) → `422 validation_failed`, `details.reason_code: unsafe_content`. Raw `<` text is allowed in API notes (the exporter escapes it); the raw-HTML check is import-only. Guarantees every creatable note can be exported and re-imported. | `NoteBody` |
| Annotation search `type` filter: `highlight`, `note` (= any note: page notes + highlights with a note), `page_note`; result items are `highlight` or `page_note` | `AnnotationTypeFilter` |
| Bookmarks: one per (user, book, page); `createBookmark` is an idempotent upsert (`201` new / `200` existing); toggle = create/delete; always private | `createBookmark` |
| Optional header `Idempotency-Key` on the creation of highlights, notes and bookmarks: see below | `IdempotencyKey` |
| `display_name` 1–50 chars after trim; default = email local part truncated to 50 chars; editable by the user (`updateMe`) and admins (`updateUser`) | `DisplayName` |
| `uploader` has only the display name and whether it is the current user, for everybody who may see the book (§8); `null` for books without a recorded uploader or whose uploader was deleted (PRD D56) | `BookDetail` |
| Upload duplicates (same SHA-256) → `200 status: skipped_duplicate` + `existing_book_id`, nothing created | `UploadResult` |
| User-password PDFs → `422 password_protected`; too many objects or pages, or 3 attempts out of time or memory → `422 pdf_too_complex` | `completeUpload` |
| New books get the info of a provider without asking (`completeUpload`, `info_source`): papers from Crossref by the DOI in the file name, metadata or `first_page_text`; everything else from the providers of Fetch Info, but only if the ISBN in the file name or metadata is the same, or title and author match. Otherwise, or if the providers fail, the book keeps the metadata of the PDF | `completeUpload` |
| Fetch Info: Google Books only if the server has `GOOGLE_BOOKS_API_KEY`, then Open Library; 5 s in total. `title` or `author` without `isbn` ignores the book's ISBN; an invalid `isbn` counts as none. `query` in the response: `isbn` not `null` = only the ISBN was searched; `null` = `title` and `author` were. If Open Library finds nothing, it is asked again without subtitle, then without author (only books whose author it does not know); `query` is the search that found the candidates. A missing key is not an error and not visible in the response | `enrichBook` |
| `password_change_suggested` on `User`: on after an admin creates the user or resets **another** user's password, off after users set their own password (`changeMyPassword`, or an admin resetting their own); `false` for the bootstrap admin. Advice only, never enforced | `User` |
| Invitations: a link `/invite#<token>` works once, for 7 days, and creates a `reader`, who is logged in at once. Only a hash of the token is stored; it is in the answer of `createInvitation` and never in a URL that is sent to the server. Unknown, used, withdrawn and expired ones, and those of former admins, all answer `404 not_found` | `createInvitation`, `acceptInvitation` |
| `series_index` needs a series: a number for a book without one → `422 validation_failed`; removing the series clears it | `BookUpdate` |
| Cover problems never fail an upload: > 2 MB, not an intact JPEG or more than 1.5 million pixels → `cover_status: invalid`, book without cover | `CoverStatus` |
| Bulk actions of admins: 1–1000 `ids`, unknown ones are ignored, all or nothing; `changed_count` counts only what really changed | `updateBooks`, `deleteBooks` |
| Reviews: one per (user, book); `rating` 1–5, `comment` optional plain text ≤ 2000 chars. `reader` and `contributor` write them, `admin` → `403 forbidden`; every logged-in user reads them. `saveMyReview` replaces the whole review (`201` new / `200` existing) | `saveMyReview`, `listBookReviews` |
| Catalog filters: `language`, `tag`, `author` and `publisher` may be repeated, up to 20 values each: OR within a filter, AND between filters. `min_rating` compares with the average rounded to one decimal; books without reviews never match | `listBooks`, `listShelfBooks` |
| Series: `finished_count` is of the current user; `first_books` are the first three by number, with what a cover needs. Order in a series: `series_index` as a number, then title, books without a number last (PRD D46) | `listSeries` |
| Series to go on with: at least one book `finished`, not all, and none `reading` (that one is in `listContinueReading`). `next_book` is the first that is not `finished`. Latest `client_updated_at` of a finished book first, then by name; there is no time of finishing, so reading in a finished book again counts too. All counts, next books and covers leave out private books of others (§8) | `listContinueSeries` |
| Pages read: a **set** of pages per user, day and book, so the same record may arrive any number of times and in any order, without `Idempotency-Key`. `day` is the date where the user was: from 90 days ago (UTC) to the date that it is at UTC+14. 1–500 pages per request, each 1–100,000 and ≤ `page_count` if the user can see the book; at most 2,000 per user and day over all books, else `422` for `pages` and nothing of the request is stored | `recordReading` |
| `recordReading` never answers `404`: a deleted book, a private one of somebody else (§8) and one that never existed are all accepted alike, and what was read stays when the book goes. A `404` from this address means a server without it, so the client keeps what it wanted to send (PRD D55) | `recordReading` |
| `today` = the date where the user is; it must be the date that it is now somewhere (UTC−12 to UTC+14). The server stores no time zone | `getAchievements` |
| Streak: days with at least one page in the longest span of days that ends today and misses at most one day of each week, Monday to Sunday; today is not missed before it is over. The goal has no influence. The cases in `testdata/streaks.json` are the reference for server and client | `Achievements` |
| Achievements only grow: a record that arrives late never makes a number smaller, a badge once earned keeps its day, and neither changes when a book is deleted or becomes private. Except `current` and `target` of the badge `series` until it is earned: they belong to `Achievements.series`, which can become another one | `Achievements` |
| A book is read to the end when its status is `finished` and at least half of its pages were recorded, or if it was `finished` before pages were recorded. So `Achievements.series` can have fewer books than `Series.finished_count` | `BadgeSeries`, `FinishedBook` |
| Marks of celebrations only go forward: an earlier day than the stored one is ignored, as is a book that is unknown, not visible (§8) or not finished; always `204`. `goal` is 5, 10, 20, 30 or 50 | `updateAchievements` |
| Import ≤ 5 MB (`413`), matched by `book_sha256`, merge + partial, imported items private & owned by importer | `importAnnotations` |

### Sending a creation again (PRD D53)

A request whose connection broke can arrive long after the client has asked what the server has. So the
creations of annotations take the header `Idempotency-Key`: 8–64 characters `A-Z a-z 0-9 _ -`, unique per user,
kept forever in `annotation_keys` in the same transaction as the annotation.

| Key | Answer |
| :--- | :--- |
| None | As always |
| Not used yet, or only by creations that failed | As always; a success (also the `200` of the bookmark upsert) uses it |
| Known, annotation is there | `200` with the annotation as it is now. The body of the request is validated, but changes nothing |
| Known, annotation was deleted | `410` `not_found`, nothing is created |
| Malformed, repeated header, or used for another kind | `422 validation_failed` with `details.fields["Idempotency-Key"]` |

* The book of the request is checked first: one that the user cannot see (§8, private books) answers `404`
  whatever the key. When it is visible again, the key still counts.
* It is a header, not a field, because servers without it ignore unknown headers but reject unknown fields. All
  invalid fields are reported together, so an invalid creation (`page: 0`) with an invalid key tells whether the
  server knows keys, and creates nothing. The web client relies on that.
* A client makes a random key per annotation, stores it before the first request, and never uses it for anything
  else, not even for the same annotation made again after a deletion. After `200` it still has to send what was
  changed since. After `410` it must not discard text that the user still wants: that gets a new key.
* To delete something that was sent but never confirmed, the client must not send its text again: others could see
  it. It uses the key for something empty and private, a highlight for a highlight and a note on page 1 for the
  rest, and deletes that. After that a late request gets `410`, or `422` if it is a bookmark. If the first request
  did arrive, the answer is `200` with the real annotation, or `422` for a bookmark, and that is deleted.
* The `200` of the bookmark upsert does not say whose bookmark it is: it may be one of another device. So the
  client sets a bookmark without `label` and changes the label afterwards, and after a failure that the user was
  told about it deletes nothing.

## 8. Files, covers & caching

* `GET /api/books/{id}/file?disposition=inline|attachment` → `302` to a presigned R2 GET (TTL 15 min),
  `Cache-Control: no-store`. The download name in `Content-Disposition` is an ASCII `filename`, plus
  `filename*=UTF-8''…` (RFC 8187) with the real name if that is not ASCII or contains `%`. pdf.js Range requests go directly to R2 (R2 CORS must allow
  `https://book.agamtech.id`, `Range` header, and expose `Content-Range`, `Accept-Ranges`, `Content-Length`).
  Readers may download only books with `download_allowed`, else `403 forbidden`; opening the URL as a page
  of its own (`Sec-Fetch-Dest` other than `empty`) counts as a download. This is no copy protection: the
  web reader needs the file, so whoever can read a book can get at it with some effort.
* `GET /api/books/{id}/cover` → `302` to presigned GET, `Cache-Control: private, max-age=600` **only if** `v`
  is the version of the current cover; with an outdated or missing `v`, and for private books, it is `no-store`.
  `Book.cover_url` is a same-origin URL with a version token (`?v=…`) that changes when the cover
  changes; `null` = no cover.
* Private books (`is_private`, PRD D48) exist only for their uploader and admins. For everybody else every
  operation answers as for an id that does not exist (`404`, except `recordReading` and `updateAchievements`, which accept any id), and counts, lists, searches and shelves leave them out. The
  one rule for this is in `internal/access`; `TestPrivateBooksPerOperation` in `internal/server` fails for an
  operation that has no check. Making a book private works at once, except that a presigned URL already handed out
  works until it expires (15 min) and a cover already in a browser cache can be shown for up to 10 min.
  Accepted risk: a search for a word that only occurs in a hidden book takes about 60 µs longer than one for a word
  that occurs nowhere.
* Upload: `createUpload` returns presigned PUT URLs; the client must send exactly the returned
  `headers` (e.g. `Content-Type: application/pdf`).

## 9. Versioning & change process

* The contract is `info.version` 1.x. Breaking changes are avoided; additive changes (new optional
  fields, new endpoints) are fine. Clients must ignore unknown response fields.
* Each track edits only its own `api/paths/<domain>.yaml` + `api/components/schemas/<domain>.yaml` +
  `api/components/examples/<domain>.yaml` (see `api/README.md`). Changes to shared files
  (`api/openapi.yaml`, `api/components/{parameters,responses}.yaml`, `schemas/common.yaml`) or to
  another track's files need the **`contract-change`** label (auto-merge disabled, human approval).
* Every PR that touches `api/` must pass `redocly lint` and re-generate `api/dist/openapi.bundled.yaml`.
