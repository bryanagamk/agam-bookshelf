# Contributing (humans & AI agents)

This repo is built by **5 parallel AI agents**, one per track, each in its own
git worktree. These rules (implementation plan §2.1–2.5) keep parallel work
merge-conflict free. Read them before starting a ticket.

## Tracks & folder ownership

| Track | Owns |
| :--- | :--- |
| **BE-1** | `internal/db`, `internal/config`, `internal/auth`, `internal/user`, `internal/progress`, `internal/annotation` |
| **BE-2** | `internal/storage`, `internal/pdfmeta`, `internal/enrich`, `internal/book`, `internal/catalog`, `internal/opds` |
| **OPS** | `Dockerfile`, `entrypoint.sh`, `litestream.yml`, `.github/`, `deploy/`, `e2e/`, `internal/annotation/mdcodec`, `internal/shelf` |
| **FE-1** | `web/src/app`, `web/src/components`, `web/src/features/{auth,catalog,book,admin,shelves,annotations-page}` |
| **FE-2** | `web/src/features/reader`, `web/src/features/annotations` |

Shared files also have an owner:

| Owner | Shared files |
| :--- | :--- |
| **BE-1** | `cmd/server`, `internal/server` (except the one-line registrations in `routes.go`), `internal/httpx`, `internal/app` (other tracks may only **add** fields to `app.Deps` for dependencies their ticket creates) |
| **OPS** | `Makefile`, `go.mod`/`go.sum`, `.github/`, `.golangci.yml`, `scripts/`, `testdata/pdf/` |
| **FE-1** | `web/src/main.tsx`, `web/package.json` (and `web/pnpm-lock.yaml`) |

`go.mod`/`go.sum` and `web/package.json`: **any track may add dependencies** it
needs (`go get`, `pnpm add`). On conflict, rebase on `main` and re-run
`go mod tidy` / `pnpm install` — never hand-merge lockfiles.

**Do not modify files owned by another track**, except the single
registration lines described below. Need a change elsewhere? Open an issue /
mark the ticket `Blocked` and explain.

## Workflow per ticket

1. Start only when every ticket in **Depends on** is `Done` (merged to `main`).
   Set the ticket to `In Progress`.
2. Work in your track's worktree on a branch named
   **`ab-XXX-<short-slug>`** (e.g. `ab-015-book-crud`), created from the latest `main`.
3. Open a PR titled **`AB-XXX: <ticket title>`**. The description contains the
   ticket DoD + global DoD checklist, **with evidence for every item** (test
   output, benchmark numbers, screenshots).
4. A separate **reviewer agent** runs `/code-review` on the PR. Findings with
   severity *important* must be fixed before merge.
5. **Auto-merge (squash)** when CI is green and the review passes → ticket `Done`.
6. Blocked for more than 2 hours (broken dependency, contract must change, DoD
   cannot be met)? Set `Blocked` and write the reason in the PR/issue for a human.

Commit messages: conventional style with the ticket id, e.g.
`feat(AB-015): add book CRUD handlers`.

## Anti-conflict rules

- **DB migrations** — file numbers are reserved per track:
  BE-1 `0001–0099`, BE-2 `0100–0199`, OPS `0200–0299`.
  The full initial schema (PRD §4) is created by AB-003.
- **Backend routing** — each feature package exports
  `func Register(r chi.Router, d *app.Deps)` and owns its routing. Wire it in
  with **exactly one line** in [`internal/server/routes.go`](internal/server/routes.go)
  (`registerAPIRoutes(api, d)` for `/api`, relative paths;
  `registerRootRoutes(r, d)` for root paths such as `/opds`, `/healthz`).
  Keep lines sorted.
- **Shared dependencies** — DB, storage, auth, config, logger, … reach feature
  packages only through [`internal/app.Deps`](internal/app/app.go). Adding a
  dependency = adding a field there (wired in `cmd/server/main.go`); the
  signatures of `server.New`, `routes.go` and `Register` never change.
- **HTTP responses** — feature packages **must** use
  [`internal/httpx`](internal/httpx/httpx.go): `httpx.WriteJSON(w, status, v)`
  and `httpx.WriteError(w, status, code, message)` (envelope
  `{"error":{"code","message","details?"}}`). Never import `internal/server`
  from a feature package (import cycle); `httpx` and `app` must not import
  feature packages.
- **OpenAPI** — the spec is split per domain:
  `api/paths/{auth,books,uploads,progress,shelves,annotations,users,system}.yaml`
  (+ `api/components/{schemas,examples}/<domain>.yaml`), bundled with
  `redocly bundle`. Conventions: [`docs/api-conventions.md`](docs/api-conventions.md);
  layout & ownership table: [`api/README.md`](api/README.md). Only edit your
  domain's files. Shared files (`api/openapi.yaml`, `components/parameters.yaml`,
  `components/responses.yaml`, `components/schemas/common.yaml`) and other
  tracks' files need the **`contract-change`** label (auto-merge disabled,
  human approval required).
  - **Codegen:** after any spec change run `make gen` (bundle →
    `web/src/api/schema.ts` → MSW data `web/src/mocks/handlers.generated.ts`)
    and commit the generated files in the same PR; never edit them by hand.
    `make lint` / CI `ci-web` run `make api-check` (redocly lint + "generated
    files up to date").
  - Frontend work can run entirely on MSW mocks (`web/src/mocks/`); choose
    scenarios with `x-mock-status` / `x-mock-example` headers.
- **Frontend routing** — each feature exports a `routes.tsx`; the main router
  only imports them.
- **Shared components** (`web/src/components`) belong to FE-1. FE-2 builds new
  components in its own folder first; FE-1 promotes them to shared if needed.
- Do not edit files owned by another track, except the single registration
  line above.

## Auto-merge safety (plan §2.3)

- Required checks on `main`: `ci-go`, `ci-web`, `ci-docker` (from AB-008),
  `e2e` (from AB-038), plus the `agent-review` status.
- Auto-merge is disabled for PRs labelled `contract-change`,
  `migration-destructive` or `security`.
- No force-push to `main`; revert through a PR.

## Checks: where they run (owner's decision, 2026-12-27)

- **On the PR:** all four CI checks, `e2e` included, must be green. If `master` has since changed code the PR also
  touches, merge `master` into the branch and wait for CI again.
- **On `master`:** CI runs again on every code merge, on the combined code. If it goes red, nothing else is merged until
  it is fixed.
- **Full local check of `master`:** once per group of merged PRs, and always before a deploy.
- Agents run the tests related to their change; the full e2e suite is CI's job.

## Wave gates (human review)

- **Gate 0:** API contract & repo structure (AB-001, AB-002) — before Wave 1.
- **Gate 1:** reader demo + mobile selection spike (AB-011, AB-041).
- **Gate 2:** end-to-end demo with mocks + real API.
- **Gate 3:** Railway staging before release.

## Global Definition of Done

- Merged to `main` through a reviewed PR.
- CI green: `go vet`, `golangci-lint`, `go test ./...`, `pnpm lint`,
  `pnpm typecheck`, `pnpm test` (locally: `make lint test`).
- New logic has unit tests (backend package coverage ≥ 70%).
- Endpoints match `api/openapi.yaml`; update the spec in the same PR.
- New env vars documented in `.env.example`; no secrets committed.
- UI is responsive at 360px, 768px and 1280px.
- Every DoD item is verifiable by a command (test, script or Playwright) and
  the evidence is in the PR.

## Test fixtures

PDF fixtures live in `testdata/pdf/` (see its README for passwords and
properties). Regenerate with `make testdata`; never edit them by hand.
