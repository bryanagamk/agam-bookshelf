// What every test starts from: `import { expect, test } from '../support/test.ts'`.
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { type APIRequestContext, expect, type Page, test as base } from '@playwright/test'
import { stage } from '../harness/env.ts'
import { readableLog } from '../harness/log.ts'
import { watch } from './guard.ts'
import { type Book, json, sample, type Sample, signIn, unique, upload, type User } from './library.ts'
import { Reader } from './reader.ts'

type Role = 'admin' | 'contributor' | 'reader'

interface TestFixtures {
  /**
   * What went wrong unnoticed (see guard.ts); the test fails when anything is left in it. Only a
   * test that provokes a problem on purpose looks at this and empties it.
   */
  problems: string[]
  /** Creates a user of whom no other test knows. */
  newUser: (role?: Role, name?: string) => Promise<User>
  /** A page in a browser of its own, in which `user` is signed in. */
  openAs: (user: User) => Promise<Page>
  /** A book that is already in the library. */
  newBook: (book?: Sample) => Promise<Book>
  /** The reader, opened at the position of the user. */
  read: (page: Page, book: Book) => Promise<Reader>
}

interface WorkerFixtures {
  /** The admin that the server created on its first start. */
  root: APIRequestContext
  /** Another one, because the server limits the uploads of each user per minute. */
  librarian: APIRequestContext
}

const createUser = async (root: APIRequestContext, role: Role, name: string) => {
  const account = { email: `${unique('user')}@e2e.test`, password: unique('sandi-') }
  const { id } = await json<{ id: number }>(
    await root.post('/api/users', { data: { ...account, role, display_name: name } }),
  )
  return { ...account, id, name }
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  baseURL: async ({}, use) => use(stage().app),

  problems: [
    async ({}, use, testInfo) => {
      const { serverLog } = stage()
      const start = statSync(serverLog).size
      const problems: string[] = []
      await use(problems)
      if (problems.length > 0 || testInfo.status !== testInfo.expectedStatus) {
        // Tests run side by side, so this may hold requests of others too.
        const body = readableLog(readFrom(serverLog, start))
        await testInfo.attach('server-log', { body, contentType: 'text/plain' })
      }
      expect(problems, 'nothing may go wrong unnoticed').toEqual([])
    },
    { auto: true },
  ],

  context: async ({ context, problems }, use) => {
    await watch(context, problems)
    await use(context)
  },

  root: [
    async ({ playwright }, use) => {
      const api = await signIn(playwright, stage().admin)
      await use(api)
      await api.dispose()
    },
    { scope: 'worker' },
  ],

  librarian: [
    async ({ playwright, root }, use) => {
      const api = await signIn(playwright, await createUser(root, 'admin', 'Pustakawan'))
      await use(api)
      await api.dispose()
    },
    { scope: 'worker' },
  ],

  newUser: async ({ playwright, root }, use) => {
    const users: User[] = []
    await use(async (role = 'reader', name = `Pembaca ${unique('p')}`) => {
      const account = await createUser(root, role, name)
      const user = { ...account, api: await signIn(playwright, account) }
      users.push(user)
      return user
    })
    await Promise.all(users.map(({ api }) => api.dispose()))
  },

  openAs: async ({ browser, problems }, use) => {
    const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = []
    await use(async (user) => {
      const context = await browser.newContext({ storageState: await user.api.storageState() })
      contexts.push(context)
      await watch(context, problems)
      return context.newPage()
    })
    for (const context of contexts) await context.close()
  },

  newBook: async ({ librarian }, use) => {
    await use((book = sample()) => upload(librarian, book))
  },

  read: async ({ isMobile }, use) => {
    await use(async (page, book) => {
      const reader = new Reader(page, book, isMobile)
      await reader.open()
      return reader
    })
  },
})

function readFrom(file: string, start: number): string {
  const descriptor = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(fstatSync(descriptor).size - start)
    readSync(descriptor, buffer, 0, buffer.length, start)
    return buffer.toString()
  } finally {
    closeSync(descriptor)
  }
}

export { expect }
