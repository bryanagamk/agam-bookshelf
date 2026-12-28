// Ports for one run of the tests, so that runs in several worktrees do not get in each other's way.
import { createServer, type Server } from 'node:net'
import type { Ports } from './env.ts'

/**
 * Below the ports that systems hand out by themselves (from 32768 on Linux, 49152 on macOS), and not
 * the 8130–8149 and 9130–9139 of older branches.
 */
const FIRST = 20_000
const BLOCKS = 100
const PER_WORKER = 10
const BLOCK_SIZE = 3 + 2 * PER_WORKER

export interface Claim {
  ports: Ports
  release: () => Promise<void>
}

/**
 * Takes a block of ports for this run. Whoever listens on its first port has the block, which only
 * one process can do at a time, and the system ends that together with the process, however it ends.
 * To look for free ports is not enough: another run can take one before it is used, or while a test
 * has its server stopped.
 */
export async function claimPorts(): Promise<Claim> {
  for (let block = 0; block < BLOCKS; block++) {
    const [lock, ...ports] = range(FIRST + block * BLOCK_SIZE, BLOCK_SIZE)
    const holder = await listen(lock, '127.0.0.1')
    if (!(holder instanceof Error)) {
      holder.unref()
      const release = () => new Promise<void>((resolve) => holder.close(() => resolve()))
      const areFree = await Promise.all(ports.map(isFree))
      if (areFree.every(Boolean)) {
        const [app, storage, ...others] = ports
        return {
          ports: {
            app,
            storage,
            deployments: others.slice(0, PER_WORKER),
            foreign: others.slice(PER_WORKER),
          },
          release,
        }
      }
      await release() // something else uses a port of it
    }
  }
  throw new Error(`no free ports from ${FIRST} to ${FIRST + BLOCKS * BLOCK_SIZE - 1}`)
}

/** Something may listen on one address only, so both are tried. */
export async function isFree(port: number): Promise<boolean> {
  for (const host of ['127.0.0.1', '::']) {
    const server = await listen(port, host)
    if (!(server instanceof Error)) await new Promise((resolve) => server.close(resolve))
    else if (server.code !== 'EAFNOSUPPORT') return false
  }
  return true
}

const range = (from: number, length: number) => Array.from({ length }, (_, index) => from + index)

function listen(port: number, host: string): Promise<Server | NodeJS.ErrnoException> {
  return new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy())
    server.once('error', resolve)
    server.listen({ port, host, exclusive: true }, () => resolve(server))
  })
}
