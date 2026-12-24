// The protection of the server against other sites, seen from a browser and without one.
// (Violations of the Content-Security-Policy fail every test, see support/guard.ts.)
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { APIRequestContext, Page } from '@playwright/test'
import { APP_PORTS, stage } from '../harness/env.ts'
import { type Book, json, signIn, type User } from '../support/library.ts'
import { expect, test as base } from '../support/test.ts'

interface Victim extends User {
  book: Book
  shelf: number
}

const test = base.extend<{ victim: Victim }, { foreign: string }>({
  /**
   * The address of a site of somebody else. It is on `localhost` as well, only on another port: for
   * the browser that is another origin but the same site, so SameSite=Lax does not hold the cookie
   * back and only the server itself can refuse. A subdomain of the real domain is such a site too.
   */
  foreign: [
    async ({}, use) => {
      const server = createServer((_, response) =>
        response.setHeader('Content-Type', 'text/html').end('<!doctype html><title>Situs lain</title>'),
      )
      await listen(server)
      await use(`http://localhost:${(server.address() as AddressInfo).port}`)
      await new Promise((resolve) => server.close(resolve).closeAllConnections())
    },
    { scope: 'worker' },
  ],

  victim: async ({ newUser, newBook }, use) => {
    const user = await newUser()
    const book = await newBook()
    const { id } = await json<{ id: number }>(
      await user.api.post('/api/shelves', { data: { name: 'Milik saya' } }),
    )
    await use({ ...user, book, shelf: id })
  },
})

/** On the first free port of those of the app: another worker may take one at the same time. */
async function listen(server: Server): Promise<void> {
  const [from, to] = APP_PORTS
  for (let port = from; port <= to; port++) {
    const done = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(port, () => resolve(true))
    })
    if (done) return
  }
  throw new Error('no free port')
}

const booksOn = async ({ api, shelf }: Victim) =>
  (await json<{ book_count: number }>(await api.get(`/api/shelves/${shelf}`))).book_count
const annotationsOf = async ({ api, book }: Victim) => {
  const { bookmarks } = await json<{ bookmarks: unknown[] }>(
    await api.get(`/api/books/${book.id}/annotations`),
  )
  return bookmarks.length
}

/** A file that the server would accept: the export of one bookmark, which is then deleted. */
async function importFile({ api, book }: Victim): Promise<string> {
  const { id } = await json<{ id: number }>(
    await api.post('/api/bookmarks', { data: { book_id: book.id, page: 2 } }),
  )
  const file = await (await api.get(`/api/books/${book.id}/annotations/export`)).text()
  expect((await api.delete(`/api/bookmarks/${id}`)).ok()).toBe(true)
  return file
}

/** Sends a request as the other site can: without asking first, and without seeing the answer. */
async function send(
  page: Page,
  url: string,
  init: { method?: 'GET'; body?: string; headers?: Record<string, string> } = {},
) {
  const answer = page.waitForResponse(url)
  await page.evaluate(
    async ([url, init]) => {
      const options = { method: 'POST', mode: 'no-cors', credentials: 'include', ...init } as const
      await fetch(url, options).catch(() => {}) // the browser may keep the answer from the page
    },
    [url, init] as const,
  )
  return answer
}

/** Submits a form of the other site; the browser then opens the answer. */
async function submit(page: Page, url: string, fields: Record<string, string>, enctype: string) {
  const answer = page.waitForResponse(url)
  await page.evaluate(
    ([url, fields, enctype]) => {
      const form = document.createElement('form')
      Object.assign(form, { method: 'post', action: url, enctype })
      for (const [name, value] of Object.entries(fields)) {
        const field = document.createElement('textarea')
        Object.assign(field, { name, value })
        form.append(field)
      }
      document.body.append(form)
      form.submit()
    },
    [url, fields, enctype] as const,
  )
  return answer
}

test.describe('a page of another origin', () => {
  test('cannot change a shelf', async ({ openAs, victim, foreign }) => {
    const { app } = stage()
    const page = await openAs(victim)
    const url = `${app}/api/shelves/${victim.shelf}/books/${victim.book.id}`
    await page.goto(foreign)

    const me = await send(page, `${app}/api/auth/me`, { method: 'GET' })
    expect(me.status(), 'the browser sends the session along').toBe(200)

    const byFetch = await send(page, url)
    expect.soft(byFetch.status(), 'fetch').toBe(403)
    expect.soft(await booksOn(victim), 'books after fetch').toBe(0)
    const byForm = await submit(page, url, {}, 'application/x-www-form-urlencoded')
    expect.soft(byForm.status(), 'form').toBe(403)
    expect.soft(await booksOn(victim), 'books after the form').toBe(0)
  })

  test('cannot import annotations', async ({ openAs, victim, foreign }) => {
    const url = `${stage().app}/api/annotations/import`
    const body = await importFile(victim)
    const page = await openAs(victim)
    await page.goto(foreign)

    const byFetch = await send(page, url, { body, headers: { 'Content-Type': 'text/plain' } })
    expect.soft(byFetch.status(), 'fetch').toBe(403)
    expect.soft(await annotationsOf(victim), 'bookmarks after fetch').toBe(0)
    // The browser writes `name=value`, so the whole file is the name.
    const byForm = await submit(page, url, { [body]: '' }, 'text/plain')
    expect.soft(byForm.status(), 'form').toBe(403)
    expect.soft(await annotationsOf(victim), 'bookmarks after the form').toBe(0)
  })

  test('cannot sign the user in as somebody else', async ({ page, victim, foreign }) => {
    const url = `${stage().app}/api/auth/login`
    const { email, password } = victim
    const body = JSON.stringify({ email, password })
    await page.goto(foreign)

    const byFetch = await send(page, url, { body, headers: { 'Content-Type': 'text/plain' } })
    expect.soft(byFetch.status(), 'fetch').toBe(403)
    const byForm = await submit(page, url, { [body.slice(0, -1) + ',"x":"']: '"}' }, 'text/plain')
    expect.soft(byForm.status(), 'form').toBe(403)
    expect(await page.context().cookies(stage().app)).toEqual([])
  })
})

test.describe('a request with a foreign Origin', () => {
  const ORIGINS = ['https://example.com', 'http://localhost:1', 'null']

  /** The status and the error code of each attempt. */
  async function attempt(call: (headers: Record<string, string>) => ReturnType<APIRequestContext['post']>) {
    for (const origin of ORIGINS) {
      const response = await call({ Origin: origin })
      const code = await response.json().then(
        (body) => (body as { error?: { code?: string } }).error?.code,
        () => undefined,
      )
      expect.soft([response.status(), code], `Origin: ${origin}`).toEqual([403, 'origin_mismatch'])
    }
  }

  test('cannot sign in', async ({ playwright, victim }) => {
    const { email, password } = victim
    const api = await playwright.request.newContext({ baseURL: stage().app })
    await attempt((headers) => api.post('/api/auth/login', { headers, data: { email, password } }))
    await api.dispose()
  })

  test('cannot put a book on a shelf or take it off', async ({ victim }) => {
    const path = `/api/shelves/${victim.shelf}/books/${victim.book.id}`
    await attempt((headers) => victim.api.post(path, { headers }))
    expect.soft(await booksOn(victim)).toBe(0)
    expect((await victim.api.post(path)).ok(), 'the app itself can').toBe(true)
    await attempt((headers) => victim.api.delete(path, { headers }))
    expect.soft(await booksOn(victim)).toBe(1)
  })

  test('cannot import annotations', async ({ victim }) => {
    const data = await importFile(victim)
    await attempt((headers) =>
      victim.api.post('/api/annotations/import', {
        headers: { ...headers, 'Content-Type': 'text/plain' },
        data,
      }),
    )
    expect.soft(await annotationsOf(victim)).toBe(0)
  })

  test('cannot sign out', async ({ playwright, victim }) => {
    const api = await signIn(playwright, victim)
    await attempt((headers) => api.post('/api/auth/logout', { headers }))
    expect.soft((await api.get('/api/auth/me')).status(), 'still signed in').toBe(200)
    await api.dispose()
  })
})

test.describe('security headers', () => {
  const asset = async (api: APIRequestContext) =>
    /\/assets\/[^"]+\.js/.exec(await (await api.get('/')).text())![0]

  for (const [name, status, path] of [
    ['a page', 200, () => '/'],
    ['an asset', 200, asset],
    ['an API answer', 200, () => '/api/auth/me'],
    ['a missing file', 404, () => '/assets/missing.js'],
    ['a missing API route', 404, () => '/api/missing'],
  ] as const) {
    test(`are on ${name}`, async ({ root }) => {
      const response = await root.get(await path(root))
      expect(response.status()).toBe(status)
      const headers = response.headers()
      const policy = parsePolicy(headers['content-security-policy'] ?? '')
      const scripts = policy.get('script-src') ?? policy.get('default-src')
      expect.soft(scripts, 'the policy limits scripts').toBeDefined()
      expect.soft(scripts ?? []).not.toContain("'unsafe-inline'")
      expect.soft(scripts ?? []).not.toContain("'unsafe-eval'")
      expect.soft(headers['x-content-type-options']).toBe('nosniff')
      const framing =
        headers['x-frame-options']?.toUpperCase() === 'DENY' ||
        policy.get('frame-ancestors')?.join() === "'none'"
      expect.soft(framing, 'cannot be shown in a frame').toBe(true)
      expect.soft(headers['referrer-policy']).toBeTruthy()
      // With it browsers may send `Origin: null` with the beacon, and the position is not saved.
      // Chromium does not, so the test of the beacon would not notice.
      expect.soft(headers['referrer-policy'] ?? '').not.toMatch(/no-referrer(?!-when-downgrade)/)
    })
  }
})

function parsePolicy(header: string): Map<string, string[]> {
  return new Map(
    header.split(';').flatMap((directive) => {
      const [name, ...values] = directive.trim().split(/\s+/)
      return name ? [[name.toLowerCase(), values] as const] : []
    }),
  )
}
