import { type ChildProcess, spawn } from 'node:child_process'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { readableLog } from './log.ts'

const STOP_MS = 10_000 // the server gives running requests 8 seconds

/** A child process of which the output goes to a file. */
export class Service {
  readonly name: string
  readonly log: string
  private readonly child: ChildProcess
  private readonly exited: Promise<void>
  private failure: Error | undefined

  constructor(name: string, command: string, args: string[], env: Record<string, string>, log: string) {
    this.name = name
    this.log = log
    const output = openSync(log, 'w')
    // Only what is named here: settings of the developer's shell must not change the outcome.
    const { PATH = '', HOME = '', TMPDIR = '' } = process.env
    this.child = spawn(command, args, {
      env: { PATH, HOME, TMPDIR, ...env },
      stdio: ['ignore', output, output],
    })
    closeSync(output)
    this.exited = new Promise((resolve) => {
      this.child.once('exit', () => resolve())
      this.child.once('error', (error) => {
        this.failure = error
        resolve()
      })
    })
    // The last resort, when Playwright itself is stopped before the teardown.
    process.once('exit', this.kill)
  }

  private readonly kill = () => void this.child.kill('SIGKILL')

  private get isRunning() {
    return !this.failure && this.child.exitCode === null && this.child.signalCode === null
  }

  /** Waits until `url` answers with 200. */
  async ready(url: string, timeout = 30_000): Promise<void> {
    const end = Date.now() + timeout
    while (this.isRunning && Date.now() < end) {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) }).catch(() => null)
      if (response?.ok) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const reason = this.failure?.message ?? (this.isRunning ? `no answer from ${url}` : 'it exited')
    throw new Error(
      `${this.name} did not start: ${reason}\n${readableLog(readFileSync(this.log, 'utf8'))}`,
    )
  }

  /** Throws when it had ended by itself or does not end properly. */
  async stop(): Promise<void> {
    const crashed = !this.isRunning
    if (!crashed) this.child.kill('SIGTERM')
    const timer = setTimeout(this.kill, STOP_MS)
    await this.exited
    clearTimeout(timer)
    process.off('exit', this.kill)
    if (crashed || this.child.signalCode === 'SIGKILL') {
      const what = crashed ? 'ended during the tests' : 'did not stop after SIGTERM'
      throw new Error(`${this.name} ${what}\n${readableLog(readFileSync(this.log, 'utf8')).slice(-4_000)}`)
    }
  }
}

/** The first port of the range on which nothing listens. */
export async function freePort(from: number, to: number): Promise<number> {
  for (let port = from; port <= to; port++) {
    // Something may listen on one address only, so both are tried.
    if ((await canListen(port, '127.0.0.1')) && (await canListen(port, '::'))) return port
  }
  throw new Error(`all ports from ${from} to ${to} are in use`)
}

function canListen(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'EAFNOSUPPORT'))
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)))
  })
}
