// A server of one test alone, which can be replaced by the next version, as a deploy does.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { APIRequestContext, PlaywrightWorkerArgs } from '@playwright/test'
import { DEPLOYMENT_PORTS, stage } from '../harness/env.ts'
import { freePort, Service } from '../harness/service.ts'
import { createUser, type Role, signIn, type User } from './library.ts'

export class Deployment {
  readonly app: string
  root!: APIRequestContext
  private readonly playwright: PlaywrightWorkerArgs['playwright']
  private readonly folder = mkdtempSync(join(tmpdir(), 'agam-e2e-deployment-'))
  private readonly secret = randomBytes(24).toString('hex')
  private readonly log: string
  private readonly clients: APIRequestContext[] = []
  private server: Service | undefined

  private constructor(playwright: PlaywrightWorkerArgs['playwright'], port: number, logs: string) {
    this.playwright = playwright
    this.app = `http://localhost:${port}`
    mkdirSync(logs, { recursive: true })
    this.log = join(logs, 'deployment.log')
  }

  /** `worker` is the parallelIndex: no two tests that run at the same time have the same. */
  static async start(playwright: PlaywrightWorkerArgs['playwright'], worker: number, logs: string) {
    const port = DEPLOYMENT_PORTS[worker]
    if (!port) throw new Error('more workers than ports in harness/env.ts')
    await freePort(port, port)
    const deployment = new Deployment(playwright, port, logs)
    await deployment.deploy('current')
    deployment.root = await deployment.signIn(deployment.admin)
    return deployment
  }

  private get admin() {
    return { email: 'admin@e2e.test', password: this.secret }
  }

  private async signIn(account: { email: string; password: string }) {
    const client = await signIn(this.playwright, account, this.app)
    this.clients.push(client)
    return client
  }

  /** Replaces the running server; sessions and data stay. */
  async deploy(version: 'current' | 'next', env: Record<string, string> = {}): Promise<void> {
    await this.stop()
    const binary = stage().binaries[version]
    if (!existsSync(binary)) throw new Error(`${binary} is missing: run \`make e2e\``)
    this.server = new Service(
      'The deployment',
      binary,
      [],
      {
        ...stage().serverEnv,
        PORT: new URL(this.app).port,
        APP_BASE_URL: this.app,
        DB_PATH: join(this.folder, 'library.db'),
        SESSION_SECRET: this.secret,
        ADMIN_EMAIL: this.admin.email,
        ADMIN_PASSWORD: this.admin.password,
        ...env,
      },
      this.log,
    )
    await this.server.ready(`${this.app}/healthz`)
  }

  async stop(): Promise<void> {
    const { server } = this
    this.server = undefined
    await server?.stop()
  }

  async newUser(name: string, role: Role = 'reader'): Promise<User> {
    const account = await createUser(this.root, role, name)
    return { ...account, api: await this.signIn(account) }
  }

  async dispose(): Promise<void> {
    for (const client of this.clients) await client.dispose()
    try {
      await this.stop()
    } finally {
      rmSync(this.folder, { recursive: true, force: true })
    }
  }
}
