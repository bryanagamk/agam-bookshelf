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
export function sample(title = `Buku ${unique('uji')}`, pageCount = 6): Sample {
  const pages = Array.from({ length: pageCount }, () => ({ leading: 16 }))
  return { title, ...samplePdf(pages, title) }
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
): Promise<APIRequestContext> {
  const { app } = stage()
  const api = await playwright.request.newContext({ baseURL: app, extraHTTPHeaders: { Origin: app } })
  await json(await api.post('/api/auth/login', { data: { email, password } }))
  return api
}

/** Uploads a book the way the page does it: straight to the storage. Without a cover. */
export async function upload(api: APIRequestContext, book: Sample): Promise<Book> {
  const { upload_id, pdf } = await json<{
    upload_id: string
    pdf: { url: string; headers: Record<string, string> }
  }>(
    await api.post('/api/uploads', {
      data: { filename: `${book.title}.pdf`, size_bytes: book.pdf.length },
    }),
  )
  // Not through `api`, which would show the cookie to the storage.
  const stored = await fetch(pdf.url, {
    method: 'PUT',
    headers: pdf.headers,
    body: new Uint8Array(book.pdf),
  })
  expect(stored.status, await stored.text()).toBe(200)
  const created = await json<{ book: { id: number; title: string } }>(
    await api.post(`/api/uploads/${upload_id}/complete`),
  )
  expect(created.book.title).toBe(book.title)
  return { ...book, id: created.book.id }
}
