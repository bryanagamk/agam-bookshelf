// What must not stay behind when Playwright ends without a teardown, as after SIGTERM or SIGKILL.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Runs the shell command, with `argument` as `$1`, as soon as this process is gone, however it ended.
 * Returns what calls it off.
 */
export function afterDeath(command: string, argument: string): () => void {
  // The shell reads from a pipe that only this process has open. `detached`: in a process group of
  // its own, so that what ends the group of this process does not end the shell.
  const shell = spawn('/bin/sh', ['-c', `while read -r _; do :; done; ${command}`, 'sh', argument], {
    stdio: ['pipe', 'ignore', 'ignore'],
    detached: true,
  })
  shell.unref()
  ;(shell.stdin as Socket).unref()
  return () => void shell.kill('SIGKILL')
}

/** A new folder outside the repository, which `remove` deletes. */
export function temporaryFolder(prefix: string): { path: string; remove: () => void } {
  const path = mkdtempSync(join(tmpdir(), prefix))
  // A moment later, when the servers that write into it are gone as well.
  const callOff = afterDeath('sleep 1; rm -rf -- "$1"', path)
  return {
    path,
    remove: () => {
      rmSync(path, { recursive: true, force: true })
      callOff()
    },
  }
}
