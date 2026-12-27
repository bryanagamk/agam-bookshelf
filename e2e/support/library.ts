import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { type APIRequestContext, type APIResponse, expect, type PlaywrightWorkerArgs } from '@playwright/test'
import { stage } from '../harness/env.ts'
import { samplePdf, writePdf } from '../reader/sample-pdf.mjs'

export interface Account {
  email: string
  password: string
}

export interface User extends Account {
  id: number
  name: string
  /** Signed in as this user, for preparing and checking what a test is not about. */
  api: APIRequestContext
}

export interface Word {
  text: string
  /** Of its ends, in points from the left of the page. */
  from: number
  to: number
}

export interface Sample {
  title: string
  pdf: Buffer
  /** Per page, in reading order. */
  words: Word[][]
}

export interface Book extends Sample {
  id: number
}

/** Unique, and one word for the search. */
export const unique = (word: string) => `${word}${randomUUID().slice(0, 8)}`

/** A PDF that no other test has, of justified text of which the place of every word is known. */
export function sample(title = `Buku ${unique('uji')}`, pageCount = 6, padding = 0): Sample {
  const pages = Array.from({ length: pageCount }, () => ({ leading: 16 }))
  return { title, ...samplePdf(pages, title, padding) }
}

const JPEG2000 = readFileSync(new URL('../fixtures/red-blue.jp2', import.meta.url))

/** One page, filled by a JPEG 2000 image: the left half red, the right half blue. */
export function jpeg2000Sample(): Sample {
  const title = `Pindaian ${unique('jpx')}`
  const content = 'q 600 0 0 800 0 0 cm /Im Do Q'
  const pdf = writePdf(
    [
      '<< /Type /Pages /Count 1 /Kids [4 0 R] >>',
      '<< /Type /XObject /Subtype /Image /Width 120 /Height 160 /Filter /JPXDecode ' +
        `/Length ${JPEG2000.length} >>\nstream\n${JPEG2000.toString('latin1')}\nendstream`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      '<< /Type /Page /Parent 1 0 R /MediaBox [0 0 600 800] ' +
        '/Resources << /XObject << /Im 2 0 R >> >> /Contents 3 0 R >>',
    ],
    title,
  )
  return { title, pdf, words: [[]] }
}

export async function json<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.status()} for ${response.url()}: ${await response.text()}`).toBe(true)
  return (await response.json()) as T
}

/** Signs in without a browser. Like a browser, it sends the Origin of the app. */
export async function signIn(
  playwright: PlaywrightWorkerArgs['playwright'],
  { email, password }: Account,
  app = stage().app,
): Promise<APIRequestContext> {
  const api = await playwright.request.newContext({ baseURL: app, extraHTTPHeaders: { Origin: app } })
  await json(await api.post('/api/auth/login', { data: { email, password } }))
  return api
}

export type Role = 'admin' | 'contributor' | 'reader'

/** Creates an account of which no other test knows. `root` is an admin. */
export async function createUser(root: APIRequestContext, role: Role, name: string) {
  const account = { email: `${unique('user')}@e2e.test`, password: unique('sandi-') }
  const { id } = await json<{ id: number }>(
    await root.post('/api/users', { data: { ...account, role, display_name: name } }),
  )
  return { ...account, id, name }
}

/** Puts a book, and a cover if there is one, into the storage the way the page does it. */
export async function startUpload(
  api: APIRequestContext,
  book: Sample,
  cover?: Buffer,
  isPrivate = false,
): Promise<string> {
  interface Put {
    url: string
    headers: Record<string, string>
  }
  const session = await json<{ upload_id: string; pdf: Put; cover: Put | null }>(
    await api.post('/api/uploads', {
      data: {
        filename: `${book.title}.pdf`,
        size_bytes: book.pdf.length,
        is_private: isPrivate,
        ...(cover && { cover: { size_bytes: cover.length } }),
      },
    }),
  )
  // Not through `api`, which would show the cookie to the storage.
  const store = async ({ url, headers }: Put, file: Buffer) => {
    const stored = await fetch(url, { method: 'PUT', headers, body: new Uint8Array(file) })
    expect(stored.status, await stored.text()).toBe(200)
  }
  await store(session.pdf, book.pdf)
  if (cover) await store(session.cover!, cover)
  return session.upload_id
}

/** Adds a book to the library. `isPrivate`: for this user and the admins only. */
export async function upload(
  api: APIRequestContext,
  book: Sample,
  cover?: Buffer,
  isPrivate = false,
): Promise<Book> {
  const created = await json<{ book: { id: number; title: string } }>(
    await api.post(`/api/uploads/${await startUpload(api, book, cover, isPrivate)}/complete`),
  )
  expect(created.book.title).toBe(book.title)
  return { ...book, id: created.book.id }
}
