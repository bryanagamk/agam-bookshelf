import type { BrowserContext, ConsoleMessage } from '@playwright/test'

/** Where the page tells about violations of the Content-Security-Policy. */
const BINDING = '__e2eCspViolation'

/** Chromium's own message about an answer; `watch` looks at the statuses itself. */
const FAILED_REQUEST = /^Failed to load resource: the server responded with a status of 4\d\d/

/**
 * Adds everything to `problems` that must never happen while the app is used: violations of the
 * Content-Security-Policy, errors that nobody caught, error messages in the console, and answers
 * with a status of 500 or more, also of the storage. Call it before the first page is opened.
 */
export async function watch(context: BrowserContext, problems: string[]): Promise<void> {
  await context.exposeBinding(BINDING, ({ frame }, violation: string) => {
    problems.push(`CSP violation on ${frame.url()}: ${violation}`)
  })
  // Runs before anything of the page itself, so it also sees what is blocked during loading.
  await context.addInitScript((binding) => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const { effectiveDirective, blockedURI, sourceFile, lineNumber, sample } = event
      const report = (window as unknown as Record<string, (violation: string) => void>)[binding]
      report(`${effectiveDirective} blocked ${blockedURI} (${sourceFile}:${lineNumber}) ${sample}`)
    })
  }, BINDING)
  // Workers have no such event here, but Chromium writes about their violations to the console.
  context.on('console', (message: ConsoleMessage) => {
    if (message.type() !== 'error' || FAILED_REQUEST.test(message.text())) return
    problems.push(`console error on ${message.page()?.url()}: ${message.text()}`)
  })
  context.on('weberror', (error) => {
    problems.push(`uncaught error on ${error.page()?.url()}: ${error.error().stack}`)
  })
  context.on('response', (response) => {
    if (response.status() < 500) return
    problems.push(`${response.status()} for ${response.request().method()} ${response.url()}`)
  })
}

const cutOff = new WeakSet<string[]>()

/**
 * For a test that cuts the connection: what Chromium says about those requests is no problem. It says
 * so at any time, also after the last step of the test.
 */
export const ignoreOffline = (problems: string[]): void => void cutOff.add(problems)

/** What the test has to explain. */
export const unexplained = (problems: string[]): string[] =>
  cutOff.has(problems)
    ? problems.filter((problem) => !problem.includes('net::ERR_INTERNET_DISCONNECTED'))
    : problems
