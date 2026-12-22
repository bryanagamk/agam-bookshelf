// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { MOCK_SAMPLE_COVER_URL, MOCK_SAMPLE_PDF_URL, resetMockState } from './handlers'
import { mockOperations } from './handlers.generated'
import { server } from './node'

const BASE = 'http://localhost'
const METHODS = ['get', 'put', 'post', 'patch', 'delete'] as const

interface SpecOperation {
  operationId: string
  method: string
  path: string
}

function specOperations(): SpecOperation[] {
  const file = fileURLToPath(new URL('../../../api/dist/openapi.bundled.yaml', import.meta.url))
  const spec = parse(readFileSync(file, 'utf8')) as {
    paths: Record<string, Record<string, { operationId?: string }>>
  }
  const out: SpecOperation[] = []
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op = item[method]
      if (op?.operationId) out.push({ operationId: op.operationId, method, path })
    }
  }
  return out
}

function samplePath(path: string): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) =>
    name === 'uploadId' ? '0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a90' : '1',
  )
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  resetMockState()
})
afterAll(() => server.close())

describe('MSW handler coverage', () => {
  const ops = specOperations()

  it('has exactly one generated handler per operationId in the bundled spec', () => {
    expect(ops.length).toBeGreaterThan(0)
    const generated = mockOperations.map((o) => o.operationId).sort()
    expect(generated).toEqual(ops.map((o) => o.operationId).sort())
    expect(new Set(generated).size).toBe(generated.length)
  })

  it.each(ops)('$operationId ($method $path) is answered by its handler', async (op) => {
    const mock = mockOperations.find((m) => m.operationId === op.operationId)!
    expect(mock.method).toBe(op.method)
    expect(mock.path).toBe(op.path)
    const hasBody = op.method !== 'get' && op.method !== 'delete'
    const res = await fetch(BASE + samplePath(op.path), {
      method: op.method.toUpperCase(),
      redirect: 'manual',
      headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
      body: hasBody ? '{}' : undefined,
    })
    expect(res.status).toBe(mock.defaultStatus)
    expect(res.headers.get('x-mock-operation')).toBe(op.operationId)
  })
})

describe('MSW smoke tests', () => {
  it('lists the sample catalog (newest first)', async () => {
    const res = await fetch(`${BASE}/api/books`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { items: { id: number; title: string }[]; next_cursor: null }
    expect(body.items.map((b) => b.id)).toEqual([5, 4, 3, 2, 1])
    expect(body.next_cursor).toBeNull()
  })

  it('routes the static continue-reading path before /api/books/:bookId', async () => {
    const res = await fetch(`${BASE}/api/books/continue-reading`)
    const body = (await res.json()) as { items: { title: string }[] }
    expect(body.items[0]?.title).toBe('Clean Architecture')
  })

  it('selects error responses and named examples on demand', async () => {
    const notFound = await fetch(`${BASE}/api/books/999`, { headers: { 'x-mock-status': '404' } })
    expect(notFound.status).toBe(404)
    expect(await notFound.json()).toMatchObject({ error: { code: 'not_found' } })

    const dup = await fetch(`${BASE}/api/uploads/0b9f6c1e-3c2a-4d7e-9a51-2f7c8e4b1a90/complete`, {
      method: 'POST',
      headers: { 'x-mock-example': 'skippedDuplicate' },
    })
    expect(await dup.json()).toMatchObject({ status: 'skipped_duplicate', existing_book_id: 1 })

    const limited = await fetch(`${BASE}/api/annotations/import?__mock_status=429`, {
      method: 'POST',
      body: '---',
    })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('42')
  })

  it('honours query selectors in overrides and generated handlers alike', async () => {
    await fetch(`${BASE}/api/auth/logout`, { method: 'POST' })
    const me = await fetch(`${BASE}/api/auth/me?__mock_status=200`)
    expect(me.status).toBe(200)
    const file = await fetch(`${BASE}/api/books/1/file?__mock_status=404`, { redirect: 'manual' })
    expect(file.status).toBe(404)
    expect(file.headers.get('x-mock-operation')).toBe('getBookFile')
  })

  it('redirects file and cover to the dev-only sample assets', async () => {
    const file = await fetch(`${BASE}/api/books/1/file?disposition=inline`, { redirect: 'manual' })
    expect(file.status).toBe(302)
    expect(file.headers.get('location')).toBe(MOCK_SAMPLE_PDF_URL)
    const cover = await fetch(`${BASE}/api/books/1/cover`, { redirect: 'manual' })
    expect(cover.headers.get('location')).toBe(MOCK_SAMPLE_COVER_URL)
  })

  it('orders handlers by segment specificity (static before parameter)', () => {
    const idx = (id: string) => mockOperations.findIndex((o) => o.operationId === id)
    expect(idx('listContinueReading')).toBeLessThan(idx('getBook'))
  })

  it('exports Markdown as text/markdown', async () => {
    const res = await fetch(`${BASE}/api/books/1/annotations/export`)
    expect(res.headers.get('content-type')).toContain('text/markdown')
    expect(await res.text()).toMatch(/^---\nagam_annotations: 1\n/)
  })

  it('keeps a mock session: logout makes getMe answer 401 until login', async () => {
    expect((await fetch(`${BASE}/api/auth/me`)).status).toBe(200)
    expect((await fetch(`${BASE}/api/auth/logout`, { method: 'POST' })).status).toBe(204)
    const me = await fetch(`${BASE}/api/auth/me`)
    expect(me.status).toBe(401)
    expect(await me.json()).toMatchObject({ error: { code: 'unauthorized' } })
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'budi@example.com', password: 'rahasia-budi-123' }),
    })
    expect(login.status).toBe(200)
    expect((await fetch(`${BASE}/api/auth/me`)).status).toBe(200)
  })
})
