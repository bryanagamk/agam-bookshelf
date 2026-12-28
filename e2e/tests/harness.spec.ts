// Runs of the tests in several worktrees must not disturb each other, and leave nothing behind.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { stage } from '../harness/env.ts'
import { claimPorts } from '../harness/ports.ts'
import { expect, test } from '../support/test.ts'

const numbers = ({ app, storage, deployments, foreign }: ReturnType<typeof stage>['ports']) => [
  app,
  storage,
  ...deployments,
  ...foreign,
]

test('runs at the same time have different ports', async () => {
  const claims = await Promise.all([claimPorts(), claimPorts(), claimPorts()])
  try {
    const all = [stage().ports, ...claims.map(({ ports }) => ports)].flatMap(numbers)
    expect(new Set(all).size).toBe(all.length)
  } finally {
    for (const { release } of claims) await release()
  }
})

test('ports that something else uses are not given out', async () => {
  const { ports, release } = await claimPorts()
  await release()
  const { server, port } = await listenOnOneOf(ports.deployments)
  try {
    const next = await claimPorts()
    await next.release()
    expect(numbers(next.ports)).not.toContain(port)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

/** Another run that looks for free ports listens on each of them for a moment. */
async function listenOnOneOf(ports: number[]) {
  for (const port of ports) {
    const server = createServer()
    const isListening = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => resolve(true))
    })
    if (isListening) return { server, port }
  }
  throw new Error(`cannot listen on any of ${ports.join(', ')}`)
}

/** A run in short: a folder and a server, of which it says where they are. */
const RUN = `
  import { temporaryFolder } from '${new URL('../harness/cleanup.ts', import.meta.url)}'
  import { Service } from '${new URL('../harness/service.ts', import.meta.url)}'
  const { path } = temporaryFolder('agam-e2e-harness-')
  const service = new Service('Sleep', 'sleep', ['300'], {}, path + '/log')
  console.log(JSON.stringify({ path, pid: service.child.pid }))
  setInterval(() => {}, 1000)
`

for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
  test(`nothing is left of a run that ends by ${signal}`, async () => {
    const run = spawn(process.execPath, ['--input-type=module', '-e', RUN], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    try {
      const line = await new Promise<string>((resolve, reject) => {
        run.stdout.once('data', (data) => resolve(String(data)))
        run.once('exit', (code) => reject(new Error(`the run ended with ${code}`)))
      })
      const { path, pid } = JSON.parse(line) as { path: string; pid: number }
      expect([existsSync(path), isRunning(pid)]).toEqual([true, true])
      run.kill(signal)
      await expect.poll(() => [existsSync(path), isRunning(pid)]).toEqual([false, false])
    } finally {
      run.kill('SIGKILL')
    }
  })
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
