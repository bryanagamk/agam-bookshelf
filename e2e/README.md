# Browser tests

[Playwright](https://playwright.dev) drives the **real app**: the production build of the server with
the embedded SPA, and a local MinIO in place of R2. No mocks and no `dev` build tag.

```sh
make e2e                                              # build the app, run everything (Chromium)
make e2e E2E_ARGS="--project=desktop reading.spec"    # arguments for Playwright
pnpm --dir e2e exec playwright show-report            # the last run, with traces of what failed
```

`make e2e` needs Go, Node.js, pnpm and `make`. The first run also installs the browser and builds the
pinned MinIO with `go install` into `~/.cache/agam-bookshelf-e2e`, which takes a few minutes.
`pnpm --dir e2e test` skips the build and uses the existing `bin/server` and `bin/server-next`.

| Variable | Meaning |
| :--- | :--- |
| `E2E_SERVER_BIN` | Another server binary than `bin/server`. It gets only the variables that `harness/global-setup.ts` names |
| `E2E_NEXT_SERVER_BIN` | The same app as if it were the next version, instead of `<server>-next` (`web/scripts/build-next.ts`) |
| `MINIO_BIN` | A MinIO binary, instead of building the pinned version |

## How it works

- `harness/` starts MinIO and the server on ports of this run alone (`harness/ports.ts`) with random
  credentials, a new database and an empty bucket, and stops and deletes all of it afterwards. The
  server cannot reach the internet. Its log is in `test-results/logs/`; a failed test has the part of
  its own time as attachment `server-log`.
- Several worktrees can run the tests at the same time: ports, storage and data belong to one run, and
  `bin/`, `test-results/` and `playwright-report/` to one worktree. Two runs in **one** worktree would
  overwrite each other's results. Nothing keeps running when a run is stopped, not even after
  `kill -9` (`harness/cleanup.ts`).
- `support/test.ts` has the fixtures: `newUser`, `openAs` (a signed-in browser of its own), `newBook`
  and `read`. Every test makes its own users and books, because all of them run side by side against
  one server.
- `support/deployment.ts` starts a server for one test alone, which that test can stop or replace by
  the next version. `tests/pwa.spec.ts` uses it for what a deploy does to open pages, and
  `tests/offline.spec.ts` for what it does to the books on the device.
- `support/slow-server.ts` stands in front of a server and answers late or never. `route` cannot do that
  for what a service worker asks.
- `support/guard.ts` watches **every** test: a violation of the Content-Security-Policy, an uncaught
  error, an error in the console or an answer of 500 or more makes it fail. `tests/guard.spec.ts`
  proves that it sees them.
- `tests/security.spec.ts` checks requests from other origins and the security headers.
- `tests/contract.spec.ts` compares the answers of the server with `api/dist/openapi.bundled.yaml`:
  status, content type, headers, and the body, also for fields that are not documented. **An operation
  without an entry in `CASES` fails.** A difference that cannot be repaired at once goes into `KNOWN`,
  whose test turns red as soon as the difference is gone.

## Rules

- `import { expect, test } from '../support/test.ts'`, never from `@playwright/test`: the guard is
  in there. Open further browsers with `openAs`.
- Find things by role and visible text. Wait for what must appear, never for an amount of time.
- No retries: a test that fails sometimes has to be repaired.
- `route` does not see requests after a redirect: intercept `/api/books/:id/file`, not the storage.
- Requests that change something need the `Origin` header of the app; `user.api` sends it, `page.request`
  does not.
- The project `mobile` runs the same tests on a phone of 360 × 740; differences of the layout belong
  in `support/reader.ts`. Selecting text with a finger and Safari still have to be tried by hand.

`fixtures/blue.jpg` is a cover of 20 × 30 pixels. `fixtures/red-blue.jp2` is the image for the JPEG 2000 decoder: 120 × 160 pixels, the left half
`#c81e1e`, the right half `#1e1ec8`, made from a PPM file with `opj_compress -i two.ppm -o red-blue.jp2`.

`reader/` holds older scripts that are run by hand, see [its README](reader/README.md).
