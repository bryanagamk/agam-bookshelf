# Annotation export samples (format v1, PRD §4.1)

Fixtures for **AB-009** (`internal/annotation/mdcodec`), **AB-023** (import API) and **AB-035**
(import UI / MSW). All files target the sample book **Clean Architecture**
(`book_sha256 = 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08`,
`page_count = 432`, book id 1 in the API sample dataset).

The rules below refine PRD §4.1 so that the codec is deterministic. They are **normative** for
AB-009/AB-023; changing them is a `contract-change`.

---

## 1. Parsing rules (decoder)

### 1.1 File level (whole file rejected → HTTP `422` / `413`)

| Check | Error |
| :--- | :--- |
| Size > 5 MB (5 242 880 bytes), checked before parsing | `413 payload_too_large` |
| Not valid UTF-8 | `invalid_format` |
| Line 1 (after an optional UTF-8 BOM) is not exactly `---`, or no closing `---` line, or YAML does not parse to a mapping | `invalid_format` |
| Front-matter > 64 KB (65 536 bytes, from the opening `---` up to and including the closing `---`; BOM and the final line ending not counted), checked before the YAML is parsed | `invalid_format` |
| `agam_annotations` missing / not an integer | `invalid_format` |
| `agam_annotations` ≠ `1` | `unsupported_format_version` (`details: {found, supported: [1]}`) |
| `book_sha256` missing or not 64 lower-case hex chars | `invalid_format` |
| No book in the collection with that hash (AB-023, not the codec) | `sha_mismatch` |

`book_title`, `exported_by`, `exported_at` are **informational** plain text (shown in the preview,
never stored, never rendered as HTML). Unknown front-matter keys are ignored. Line endings `\n` or
`\r\n` are accepted; line numbers are 1-based and count the front-matter lines.

### 1.2 Items

* An **item** is a line containing an annotation comment matched by
  `<!--\s*agam:([a-z_]+)\s*(.*?)\s*-->` (first, non-greedy match). Any other text — headings
  (`## Halaman N` is cosmetic; the page comes from the JSON), paragraphs, ordinary
  `<!-- … -->` comments, blockquotes not directly attached to a highlight — is **ignored**.
* `line` of an item = line number of its comment.
* Comment kinds: `highlight`, `note` (page note), `bookmark`. A highlight's note is part of the
  highlight item. In the API report (`ImportItem.kind`) they are named `highlight`, **`page_note`**
  and `bookmark` (`agam:note` → `page_note`); the tables below use the API names.

**Context per kind**

| Kind | Comment line must be | Content |
| :--- | :--- | :--- |
| `highlight` | the comment alone (surrounding whitespace allowed) | **quote** = the contiguous run of blockquote lines (`>` …) *immediately above* the comment line (no blank line in between); strip `>` and one optional following space from each line, join with `\n`, trim. **note** (optional) = skip blank lines after the comment; if the next line starts with `**Note:**`, the note body is the rest of that line (leading spaces stripped) plus all following lines up to the *terminator*, trimmed. If that first non-blank line does not start with `**Note:**`, the highlight has no note and the text is ignored. `**Note:**` with an empty body = no note. |
| `note` (→ `page_note`) | the comment alone | **body** = all lines after the comment up to the *terminator*, trimmed. |
| `bookmark` | a list item: `^\s*[-*+]\s+(text)\s*<comment>\s*$` | **label** = `text` with a leading `Halaman <digits>` removed, then a leading separator `—`, `–` or `-` (with spaces) removed, trimmed. Empty → `""`. |

**Terminator** (ends a note body): a line that is an ATX heading (`^#{1,6}(\s|$)`), a line starting
with `>` (after ≤ 3 spaces), a line containing `<!-- agam:` (any annotation comment), or EOF.
Consequence: human text typed *inside* a note region (before the next heading/blockquote/comment)
becomes part of that note; text after a heading is ignored.

**Unescaping** (after the raw-HTML check and before the link check of step 8 below): in quote, note body and label replace `&lt;` → `<`,
`&gt;` → `>`, `&amp;` → `&` (only these three entities, single pass). In note bodies, a line matching
`^\\+#` (one or more backslashes followed by `#`) loses **exactly one** leading backslash (inverse of
the encoder rule in §2, so `#`, `\#`, `\\#` … all round-trip).

**Preview** (`ImportItem.preview`, AB-023): the item's extracted text — highlight quote, page-note
body, bookmark label — obtained with the context rules above (independent of JSON validity),
unescaped, whitespace runs collapsed to one space, trimmed; the first 120 code points plus `…` only
if truncated. `null` only when no text could be extracted (`malformed_comment`, `unknown_kind`,
`missing_quote`, `empty_body`, empty bookmark label).

### 1.3 Item validation (first failure wins, in this order)

| # | Check | `reason_code` |
| :-: | :--- | :--- |
| 1 | Text after `-->` on the same line, text before the comment for `highlight`/`note`, a bookmark comment not on a list item, or several `agam:` comments on one line | `malformed_comment` |
| 2 | Comment kind not `highlight` / `note` / `bookmark` (item `kind = null`) | `unknown_kind` |
| 3 | Comment payload is not a JSON **object** | `malformed_json` |
| 4 | `page` missing, not an integer, or < 1 (the API import report then shows `page: null`, e.g. `mixed-invalid.md` line 30 with `"page":0` → `page: null`; codec tests must not expect `0`) | `invalid_page` |
| 5 | (highlight) `color` missing or not `yellow`/`green`/`blue`/`red` | `invalid_color` |
| 6 | (highlight) `rects` missing, not a non-empty array (≤ 200) of arrays of exactly 4 numbers each within 0–1, or a rect off the page: `x + w > 1` or `y + h > 1` (tolerance 1e-6) — same rule as `createHighlight` | `invalid_rects` |
| 7 | (highlight) no quote → `missing_quote`; (note) empty body → `empty_body` | `missing_quote` / `empty_body` |
| 8 | Raw (still escaped) quote / note body / label contains `<` followed by an ASCII letter, `/`, `!` or `?` (raw HTML / comments — **import only**; legitimate `<` text is always exported escaped as `&lt;`), **or** a note body (page note or highlight note, **after unescaping**, so that `[x](&lt;https://a.id&gt;)` is checked as `[x](<https://a.id>)`) contains a Markdown link/image destination `](dest)` where `dest` (whitespace and an optional `<` trimmed) does not start with `http:`, `https:`, `mailto:` or `#` (case-insensitive). This rejects `javascript:`, `data:`, `vbscript:` **and** schemeless/relative links (`foo`, `/x`, `//host`); fragment links (`#bab-3`) are allowed. Quotes and labels are plain text and are **not** link-checked (`f[i](x)` is a valid quote). The API applies **only the link part** to `createNote`/`updateNote` bodies (`422`, `reason_code: unsafe_content`), so every creatable note is importable. Only inline destinations `](dest)` are checked: reference links (`[a]: javascript:…`) and escaped autolinks (`&lt;javascript:…&gt;`) **pass**, so the note renderer must have its own protocol allow-list | `unsafe_content` |
| 9 | After unescaping: quote > 10 000, note body > 10 000, or label > 200 characters | `content_too_long` |
| 10 | (needs the target book) `page` > `page_count` | `page_out_of_range` |
| 11 | (merge, AB-023) identical annotation already owned by the importer, or earlier in the same file → status `skipped` | `duplicate` |

Unknown JSON fields are ignored (`__proto__`, `user_id`, `is_public`, … have no effect: imported
items are always **private and owned by the importer**).

Steps 1–9 are pure codec checks (`Decode`). Step 10 needs `page_count` (codec validation helper or
AB-023). Step 11 is AB-023 merge logic.

**Duplicate identity:** bookmark = same `page`; highlight = `page` + `quote` + `rects` (exact numbers)
+ note body (`""` if none); page note = `page` + `body`. Colour is not part of the identity.

## 2. Encoding rules (exporter)

* Front-matter: the five keys of PRD §4.1 in that order, string values double-quoted (JSON-style
  escaping), `book_title` and `exported_by` cut off after 1 000 characters; `exported_by` = exporter's `display_name`; `exported_at` = RFC 3339 UTC.
* `# <book title> — Anotasi`, then one `## Halaman <n>` section per page with items, pages ascending;
  within a page: highlights ordered by their first rect (`y`, then `x`), then page notes by `created_at`.
* Highlight: quote lines each prefixed `> ` (empty line → `>`), then the comment
  `<!-- agam:highlight {"page":…,"color":…,"rects":…} -->` (compact JSON, shortest round-trip number
  formatting), then — if it has a note — a blank line and `**Note:** <body>`.
* Page note: comment `<!-- agam:note {"page":…} -->` followed directly by the body.
* `## Bookmarks` section last (omitted when there are none): `- Halaman <n> — <label>` or
  `- Halaman <n>` when the label is empty, each followed by ` <!-- agam:bookmark {"page":…} -->`.
* Escaping: in quote, note body and label replace `&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`; label
  newlines become spaces; note-body lines matching `^\\*#` (zero or more backslashes then `#`) get one
  extra `\` prefix (`# x` → `\# x`, `\# x` → `\\# x`), which the decoder removes again. One blank line
  between blocks.
* Visibility and ids are not exported.
* Round-trip guarantee: `Decode(Encode(x)) == x`, except that
  * text comes back normalised: quotes and note bodies are trimmed and CRLF becomes LF; in labels every
    line break becomes one space; invalid UTF-8 becomes U+FFFD. AB-023 must compare duplicates on
    normalised text;
  * an annotation whose note has a link that step 8 rejects is exported, but fails on import. The API
    does not accept such notes;
  * an export larger than 5 MB is written, but rejected on import (`413`).

---

## 3. Fixtures and expected results

Counts assume `page_count = 432` and an importer with **no existing annotations** on the book.
“Decode” = codec only (steps 1–9); “Import” = full AB-023 result (steps 1–11).

### `valid-basic.md` — 8 items, all valid

| Line | Kind | Page | Expected |
| :-: | :--- | :-: | :--- |
| 14 | highlight | 12 | yellow; quote `Arsitektur yang baik membuat sistem mudah dipahami dan dikembangkan.`; note `Bandingkan dengan bab 5.` |
| 20 | page_note | 15 | body `Catatan halaman tanpa highlight.` |
| 27 | highlight | 45 | green; 2 rects; quote `Ketergantungan kode sumber harus mengarah ke dalam,\nmenuju kebijakan tingkat tinggi.`; no note |
| 32 | highlight | 102 | blue; quote **unescaped** to `Gunakan antarmuka Repository<Order> sebagai port & adapter.`; multi-line Markdown note `Poin penting:\n- *dependency inversion*\n- lihat [diagram](https://example.com/diagram)` |
| 41 | highlight | 230 | red; no note (next non-blank line is a comment, not `**Note:**`) |
| 43 | page_note | 230 | body `Catatan kedua di halaman yang sama, **tebal** dan _miring_.` |
| 48 | bookmark | 20 | label `Mulai bab 3` |
| 49 | bookmark | 88 | label `""` |

Decode: 8 valid / 0 errors (4 highlights in all 4 colours, 2 with notes; 2 page notes; 2 bookmarks).
All rects are on-page (`x + w ≤ 1`, `y + h ≤ 1`).
Import: added 8, skipped 0, failed 0. Importing it **again** → added 0, skipped 8 (idempotent).

### `valid-edited-by-human.md` — 5 items, all valid; human text ignored

Same data as the first part of `valid-basic.md`, edited by a human:
unknown front-matter key `catatan_tambahan`, changed `book_title`, paragraphs before/after the H1,
a numbered "table of contents", an edited heading `## Halaman 12 (penting!)`, a `### Komentar Siti`
heading + paragraph after the note, a stray blockquote not attached to any comment, an ordinary HTML
comment, a paragraph after the page-45 highlight without `**Note:**`, an extra JSON field
`extra_field`, a `*` list marker, an edited bookmark label and a closing paragraph.

| Line | Kind | Page | Expected |
| :-: | :--- | :-: | :--- |
| 22 | highlight | 12 | yellow; note `Bandingkan dengan bab 5.` (ends at the `###` heading) |
| 36 | page_note | 15 | body `Catatan halaman tanpa highlight.` |
| 42 | highlight | 45 | green; quote `Ketergantungan kode sumber harus mengarah ke dalam, menuju kebijakan tingkat tinggi.` (one line); **no note** |
| 50 | bookmark | 20 | label `Mulai bab 3 (label diedit Siti)` |
| 51 | bookmark | 88 | label `""` |

Decode: 5 valid / 0 errors. Line 32 (`<!-- komentar HTML biasa … -->`) is **not** an item.
Import into an empty account: added 5. Import into an account that already imported
`valid-basic.md`: added 1 (line 42 — its quote is one line instead of two, so it is a different
highlight), skipped 4 (lines 22, 36 identical; lines 50, 51 bookmark identity is the page only, so
the edited label does not matter).

### `mixed-invalid.md` — 17 items: 4 added, 1 skipped, 12 failed (partial import)

| Line | Kind | Page | Expected | Stage |
| :-: | :--- | :-: | :--- | :--- |
| 14 | highlight | 12 | ✅ valid (with note) | — |
| 20 | page_note | 15 | ✅ valid | — |
| 26 | highlight | 999 | ❌ `page_out_of_range` | book |
| 30 | page_note | — | ❌ `invalid_page` (JSON `"page":0`; report shows `page: null`) | decode |
| 36 | highlight | 50 | ❌ `invalid_rects` (w = 1.2 > 1, also x + w > 1) | decode |
| 39 | highlight | 50 | ❌ `invalid_rects` (3 numbers) | decode |
| 44 | highlight | 51 | ❌ `invalid_color` (`purple`) | decode |
| 49 | highlight | — | ❌ `malformed_json` (missing `}`) | decode |
| 53 | highlight | 53 | ❌ `missing_quote` (blank line above) | decode |
| 59 | page_note | 54 | ❌ `empty_body` (next line is a heading) | decode |
| 63 | — | — | ❌ `unknown_kind` (`agam:drawing`) | decode |
| 66 | highlight | 61 | ✅ valid | — |
| 70 | page_note | 70 | ❌ `content_too_long` (10 001 chars) | decode |
| 75 | bookmark | 20 | ✅ valid, label `Mulai bab 3` | — |
| 76 | bookmark | 500 | ❌ `page_out_of_range` | book |
| 77 | bookmark | — | ❌ `invalid_page` (`"dua"`); preview `Halaman dua` (no digits to strip) | decode |
| 78 | bookmark | 20 | ⏭ `skipped` / `duplicate` (same page as line 75), label `Duplikat di file yang sama` | merge |

Decode: **7 decoded items** (lines 14, 20, 26, 66, 75, 76, 78) and **10 decode errors** (lines 30,
36, 39, 44, 49, 53, 59, 63, 70, 77). Book validation then fails lines 26 and 76 (→ **12 failed** in
total) and merge skips line 78.
Import: added 4, skipped 1, failed 12; the 4 valid items are stored in one transaction.

### `wrong-version.md` — whole file rejected

`agam_annotations: 2` → `422 unsupported_format_version`, `details: {found: 2, supported: [1]}`.
No items are parsed or reported (the highlight on line 14 would otherwise be valid).

### `malicious.md` — 11 items: 2 valid, 9 failed; nothing executes

Front-matter `book_title` / `exported_by` contain HTML: **not** an error (informational plain text;
UI must render it as text). The H1 with `<script>` is outside any item → ignored.

| Line | Kind | Page | Expected |
| :-: | :--- | :-: | :--- |
| 14 | highlight | 12 | ❌ `unsafe_content` (`<script>` in quote) |
| 19 | highlight | 13 | ❌ `unsafe_content` (`<img onerror>` in its note → whole highlight item fails) |
| 25 | page_note | 14 | ❌ `unsafe_content` (`JaVaScRiPt:` link scheme, case-insensitive) |
| 30 | page_note | 15 | ❌ `unsafe_content` (`<iframe>`) |
| 35 | page_note | 16 | ❌ `malformed_comment` (`<script>` after `-->` on the same line) |
| 41 | highlight | 17 | ❌ `malformed_comment` (JSON string tries to close the comment early; text remains after the first `-->`) |
| 46 | highlight | 18 | ✅ valid; escaped quote decodes to the literal text `Contoh kode: <script>alert(1)</script> ditulis sebagai teks.` (stored as text, rendered escaped) |
| 51 | highlight | 19 | ❌ `invalid_rects` (`rects` is a string) |
| 55 | page_note | 21 | ✅ valid; `__proto__` / `user_id` ignored; imported as the importer's private note |
| 60 | page_note | 22 | ❌ `unsafe_content` (`data:` image URI) |
| 65 | bookmark | 20 | ❌ `unsafe_content` (`<b onmouseover>` in label) |

Decode: 2 valid / 9 errors. Import: added 2, skipped 0, failed 9.

### Other cases AB-009 must cover in unit tests (no fixture file)

* File > 5 MB → `ErrTooLarge` / HTTP `413` (generate in the test).
* No front-matter / invalid YAML / invalid UTF-8 → `invalid_format`.
* `book_sha256` unknown → `422 sha_mismatch` (AB-023).
* Fuzzing: arbitrary bytes never panic.
