// Starts what production consists of: the server binary with the embedded SPA, and an S3 server
// (MinIO) in place of R2. Everything is new for every run and is stopped and removed afterwards.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { temporaryFolder } from './cleanup.ts'
import { publishStage } from './env.ts'
import { claimPorts } from './ports.ts'
import { Service } from './service.ts'

/** Keep in sync with MINIO_VERSION in .github/workflows/ci.yml. */
const MINIO_VERSION = 'RELEASE.2025-09-07T16-13-09Z'
const BUCKET = 'agam-e2e'

const repository = fileURLToPath(new URL('../..', import.meta.url))
const logs = fileURLToPath(new URL('../test-results/logs', import.meta.url))
const secret = () => randomBytes(24).toString('hex')

/** MINIO_BIN, or the pinned version, built once from the Go module into a cache outside the repo. */
function minioBinary(): string {
  if (process.env.MINIO_BIN) return process.env.MINIO_BIN
  const cache = process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache')
  const folder = join(cache, 'agam-bookshelf-e2e', `minio-${MINIO_VERSION}`)
  const binary = join(folder, 'minio')
  if (!existsSync(binary)) {
    console.log(`Building MinIO ${MINIO_VERSION} once into ${folder} (takes a few minutes)…`)
    mkdirSync(folder, { recursive: true })
    // Moved when it is complete: a run in another worktree may look for it, or build it, right now.
    const build = mkdtempSync(join(folder, 'build-'))
    try {
      execFileSync('go', ['install', `github.com/minio/minio@${MINIO_VERSION}`], {
        cwd: tmpdir(), // not the module of this repository
        env: { ...process.env, GOBIN: build },
        stdio: 'inherit',
      })
      renameSync(join(build, 'minio'), binary)
    } finally {
      rmSync(build, { recursive: true, force: true })
    }
  }
  return binary
}

/** E2E_SERVER_BIN, or what `make build` leaves in bin/. */
function serverBinary(): string {
  const binary = process.env.E2E_SERVER_BIN ?? join(repository, 'bin', 'server')
  if (!existsSync(binary)) throw new Error(`${binary} is missing: run \`make e2e\` or \`make build\``)
  return binary
}

/** The tests would say little about production with another kind of build. */
async function checkBuild(app: string): Promise<void> {
  const page = await fetch(app).then((response) => response.text())
  if (!page.includes('/assets/')) throw new Error('the server was built without the SPA: run `make build`')
  const me = await fetch(`${app}/api/auth/me`, { headers: { 'X-Dev-User': '1:admin' } })
  if (me.status !== 401) throw new Error('the server was built with the tag `dev`: run `make build`')
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const server = serverBinary()
  const minio = minioBinary()
  const { ports, release } = await claimPorts()
  const { path: folder, remove } = temporaryFolder('agam-e2e-')
  const running: Service[] = []
  const stop = async () => {
    const failures: unknown[] = []
    // The server first: it still uses the storage.
    for (const service of running.toReversed()) {
      await service.stop().catch((error: unknown) => failures.push(error))
    }
    remove()
    await release()
    if (failures.length > 0) throw new AggregateError(failures, failures.map(String).join('\n'))
  }

  try {
    mkdirSync(logs, { recursive: true })
    const app = `http://localhost:${ports.app}`
    const storage = `http://127.0.0.1:${ports.storage}`
    const key = { id: secret(), secret: secret() }

    mkdirSync(join(folder, 'storage', BUCKET), { recursive: true }) // MinIO: a folder is a bucket
    const s3 = new Service(
      'MinIO',
      minio,
      ['server', '--address', new URL(storage).host, join(folder, 'storage')],
      {
        MINIO_ROOT_USER: key.id,
        MINIO_ROOT_PASSWORD: key.secret,
        MINIO_BROWSER: 'off',
        MINIO_UPDATE: 'off',
        // Like deploy/r2-cors.json, not the default that allows every origin.
        MINIO_API_CORS_ALLOW_ORIGIN: [
          app,
          ...ports.deployments.map((port) => `http://localhost:${port}`),
        ].join(','),
      },
      join(logs, 'minio.log'),
    )
    running.push(s3)
    await s3.ready(`${storage}/minio/health/ready`)

    const serverEnv = {
      R2_ENDPOINT: storage,
      R2_BUCKET: BUCKET,
      R2_ACCESS_KEY_ID: key.id,
      R2_SECRET_ACCESS_KEY: key.secret,
      // Required, but only read by the litestream process, which does not run here.
      LITESTREAM_BUCKET: 'unused',
      LITESTREAM_ENDPOINT: storage,
      // Nobody listens there: a test must never reach Open Library or Google Books. Go does not
      // use a proxy for the storage on the loopback address.
      HTTP_PROXY: 'http://127.0.0.1:1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
    }
    const admin = { email: 'admin@e2e.test', password: secret() }
    const web = new Service(
      'The server',
      server,
      [],
      {
        PORT: new URL(app).port,
        APP_BASE_URL: app,
        DB_PATH: join(folder, 'library.db'),
        SESSION_SECRET: secret(),
        ADMIN_EMAIL: admin.email,
        ADMIN_PASSWORD: admin.password,
        ...serverEnv,
      },
      join(logs, 'server.log'),
    )
    running.push(web)
    await web.ready(`${app}/healthz`)
    await checkBuild(app)
    const binaries = { current: server, next: process.env.E2E_NEXT_SERVER_BIN ?? `${server}-next` }
    publishStage({ app, storage, ports, admin, serverLog: web.log, binaries, serverEnv })
    return stop
  } catch (error) {
    await stop().catch(() => {}) // the first error says more
    throw error
  }
}
