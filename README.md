# Agam Bookshelf

A lightweight, single-service **PDF library**: upload PDFs, browse and search
the catalog, read in the browser (pdf.js) with synced reading progress, and
keep **bookmarks, highlights and notes** (private or public, exportable to
Markdown). E-readers can browse the collection over **OPDS 1.2**.

Everything ships as **one Go binary**: the JSON API, the OPDS feed and the
React SPA (embedded with `go:embed`). Data lives in SQLite (WAL + FTS5,
replicated by Litestream); PDFs and covers live in Cloudflare R2.
Production: <https://book.agamtech.id> (Railway).

- Product requirements: [`docs/prd.md`](docs/prd.md)
- Implementation plan & tickets: [`docs/implementation-plan.md`](docs/implementation-plan.md)
- Deploying to Railway with R2 and Google Books: [`docs/deploy-railway.md`](docs/deploy-railway.md)
- Operations (backup, restore, database incidents): [`docs/runbook.md`](docs/runbook.md)
- How agents/contributors work in this repo: [`CONTRIBUTING.md`](CONTRIBUTING.md)

## Repository layout

```
cmd/server/          main package (single binary)
internal/server/     root router, SPA handler, central route registration (routes.go)
internal/app/        app.Deps: shared dependencies passed to every Register(r, d)
internal/httpx/      JSON response & error envelope helpers (WriteJSON, WriteError)
internal/<feature>/  feature packages (db, auth, book, catalog, annotation, opds, …)
api/                 OpenAPI contract, split per domain (AB-002)
web/                 Vite + React + TypeScript + Tailwind SPA
  web/embed.go       go:embed of the built SPA (web/dist/app) with placeholder fallback
scripts/gen-testdata generator for the PDF fixtures
testdata/pdf/        PDF fixtures (see testdata/pdf/README.md)
e2e/                 browser tests of the production build (see e2e/README.md)
docs/                PRD, implementation plan, deploy guide, runbook
```

## Prerequisites

- Go **1.26.12+** (an older Go, from 1.21, downloads it by itself)
- Node.js **22+** (CI uses 24) and **pnpm 9** (`corepack enable` or `npm i -g pnpm@9`)
- GNU Make, Bash

`golangci-lint` is optional: `make lint` runs a pinned version through
`go run` if it is not installed.

## Running locally

```sh
cp .env.example .env     # optional: `make dev` has defaults for everything
make deps                # pnpm install + go mod download
make dev                 # Go server on :8080 + Vite on :5173
```

Open <http://localhost:5173>. Vite proxies `/api` and `/opds` to the Go
server (Go port: `make dev PORT=9000`). `Ctrl-C` stops both; if either
process exits, the other is stopped too. Go code is not hot-reloaded — re-run
`make dev` after Go changes (Vite does HMR for the SPA).

`make dev` builds the server with the Go build tag `dev`. Such a build reads
`.env` (real environment variables win), runs without R2 when both R2 keys are
empty, listens on `127.0.0.1` only and accepts a fake login through the header
`X-Dev-User: <id>:<role>` (role `admin` or `reader`):

```sh
curl -H 'X-Dev-User: 1:admin' http://localhost:8080/api/...
```

The normal login works too. The first start with an empty database creates the
admin `ADMIN_EMAIL` / `ADMIN_PASSWORD` (`make dev` without `.env`:
`admin@example.com` / `dev-admin-password`).

Production builds do not contain the header stub. Never deploy a `dev` build.

Production-like single binary:

```sh
make build               # builds web/dist/app, then bin/server with the SPA embedded
set -a; . ./.env.production; set +a   # your own (git-ignored) file with every variable
./bin/server                          # http://localhost:8080
```

This binary does not read `.env` and has no development defaults: it exits with
code 1 and lists the problems when a variable marked `[required]` in
[`.env.example`](.env.example) is missing, invalid or still a `change-me`
placeholder.

## Make targets

| Target | What it does |
| :--- | :--- |
| `make dev` | Go server + Vite dev server together (proxy `/api`, `/opds`) |
| `make build` | Build the SPA, then one static binary `bin/server` (`CGO_ENABLED=0`) |
| `make test` | `go test ./...` + `pnpm test` (Vitest) |
| `make e2e` | Build the app and run the browser tests (Playwright) against it and a local MinIO, see [`e2e/README.md`](e2e/README.md) |
| `make lint` | `go vet`, `golangci-lint`, `pnpm lint` (ESLint), `pnpm typecheck` (tsc) |
| `make audit` | Known vulnerabilities: `govulncheck` (reachable Go code) and `pnpm audit` (high and critical, including dev dependencies). CI runs the same |
| `make gen` | Code generation from the OpenAPI contract (`pnpm gen:api`, AB-002) |
| `make docker-build` | Build the production image (`IMAGE`, default `agam-bookshelf:local`) |
| `make docker-check` | Test that image: size < 50 MB compressed, container smoke test, backup and restore |
| `make testdata` | Regenerate the PDF fixtures in `testdata/pdf/` |
| `make deps` | Install Go and web dependencies |
| `make clean` | Remove `bin/` and `web/dist/app` |

## Production image

`make docker-build` builds the image that Railway runs: the server as a child of
Litestream, which replicates the database to R2. `make docker-check` needs only
Docker, Python 3 and curl; it starts its own S3 server and removes everything
afterwards. On an empty volume the container restores the database from the
backup, and it refuses to start when the backup cannot be read. See
[`docs/runbook.md`](docs/runbook.md).

Set `GOMEMLIMIT=200MiB` on the Railway service: a soft limit for the Go heap,
read by the Go runtime of both processes.

## How the SPA is embedded

`go:embed` cannot reach outside its package directory, so the embed lives in
`web/embed.go` (package `web`). Vite builds into **`web/dist/app`**, while
`web/dist/.gitkeep` is committed. That means:

- a fresh clone can `go build ./...` / `go test ./...` **without** building
  the SPA — the binary then serves the placeholder in `web/fallback/` and logs
  a warning;
- `vite build` empties only `web/dist/app`, so the working tree stays clean.

`vite build` also writes `.gz` and `.br` copies of the text files
(`web/scripts/precompress.ts`), and the server picks one by `Accept-Encoding`
(`internal/server/static.go`). Nothing is compressed per request. API answers are
never compressed: they hold session data (BREACH). Without the copies, as in dev
and test builds, the originals are sent.

Routing: unknown `/api/*` paths return JSON
`{"error":{"code":"not_found","message":"…"}}`; any other path that is not a
file serves `index.html` (client-side routing); missing files with an
extension (e.g. `/assets/x.js`) return 404.

## Environment variables

See [`.env.example`](.env.example) (PRD §5). Never commit real secrets.
