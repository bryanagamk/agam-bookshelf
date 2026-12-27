import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, networkError } from '@/api/errors'
import type { components } from '@/api/schema'
import { disconnectedError, passwordError, storageError } from './upload-error'
import { UploadQueue, type UploadDeps, type UploadState } from './upload-queue'

type Result = components['schemas']['UploadResult']

const pdf = (name: string, size = 10) =>
  new File(['x'.repeat(size)], name, { type: 'application/pdf', lastModified: 1 })
const failure = (status: number, code: string, more = {}) =>
  new ApiError({ status, code: code as ApiError['code'], message: `Pesan ${code}`, ...more })
const target = (key: string) => ({ url: key, method: 'PUT' as const, headers: {}, expires_at: '' })
const result = (upload_id: string, change: Partial<Result> = {}) =>
  ({ upload_id, status: 'created', book: { id: 1 }, cover_status: 'ok', ...change }) as Result
const later = (ms = 100) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000)

const NOTHING = { cover: null, text: '' }

let sessions = 0
let signedIn = true
let deps: { [K in keyof UploadDeps]: ReturnType<typeof vi.fn<UploadDeps[K]>> }
let queue: UploadQueue

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() }))
  sessions = 0
  signedIn = true
  deps = {
    readFirstPage: vi.fn(async () => ({ cover: new Blob(['jpeg']), text: 'doi:10.1234/abc' })),
    createUpload: vi.fn(async ({ filename, cover }) => {
      sessions += 1
      return {
        upload_id: `${filename}#${sessions}`,
        pdf: target(filename),
        cover: cover ? target(`${filename}.jpg`) : null,
        expires_at: '',
      }
    }),
    put: vi.fn(async (_target, _body, signal) => {
      await later()
      signal.throwIfAborted()
    }),
    completeUpload: vi.fn(async (id) => {
      await later()
      return result(id)
    }),
    isCurrentUser: vi.fn(() => signedIn),
    onCreated: vi.fn(),
    onForbidden: vi.fn(),
  }
  queue = new UploadQueue(deps)
})
afterEach(() => {
  queue.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const states = () => queue.getSnapshot().items.map(({ state }) => state)
const steps = () => states().map(({ step }) => step)
const only = <S extends UploadState['step']>(step: S) => {
  const [state] = states()
  expect(state?.step).toBe(step)
  return state as Extract<UploadState, { step: S }>
}
const pdfPuts = () => deps.put.mock.calls.filter(([{ url }]) => url.endsWith('.pdf'))

describe('order', () => {
  it('sends the text of the first page, by which the server recognises papers', async () => {
    queue.add([pdf('a.pdf')])
    await seconds(5)
    only('done')
    expect(deps.completeUpload).toHaveBeenCalledWith('a.pdf#1', { first_page_text: 'doi:10.1234/abc' })
  })

  it('renders one cover, sends three files and completes one at a time', async () => {
    const running = { cover: 0, put: 0, complete: 0 }
    const most = { ...running }
    const track = async (kind: keyof typeof running) => {
      running[kind] += 1
      most[kind] = Math.max(most[kind], running[kind])
      await later()
      running[kind] -= 1
    }
    deps.readFirstPage.mockImplementation(async () => {
      running.cover += 1
      most.cover = Math.max(most.cover, running.cover)
      await later(1)
      running.cover -= 1
      return NOTHING
    })
    deps.put.mockImplementation(() => track('put'))
    deps.completeUpload.mockImplementation(async (id) => {
      await track('complete')
      return result(id)
    })
    queue.add(Array.from({ length: 10 }, (_, index) => pdf(`${index}.pdf`)))
    await seconds(5)
    expect(steps()).toEqual(Array(10).fill('done'))
    expect(most).toEqual({ cover: 1, put: 3, complete: 1 })
    expect(deps.onCreated).toHaveBeenCalledTimes(10)
  })

  it('reports the bytes of each file', async () => {
    deps.put.mockImplementation(async ({ url }, _body, _signal, onProgress) => {
      if (url.endsWith('.pdf')) onProgress?.(4)
      await later()
    })
    queue.add([pdf('a.pdf')])
    await vi.advanceTimersByTimeAsync(150)
    expect(only('uploading').loaded).toBe(4)
  })

  it('sends the size of the cover and the cover itself', async () => {
    queue.add([pdf('a.pdf')])
    await seconds(1)
    expect(deps.createUpload.mock.calls[0]![0]).toEqual({
      filename: 'a.pdf',
      size_bytes: 10,
      is_private: false,
      cover: { size_bytes: 4 },
    })
    expect(deps.put.mock.calls.map(([{ url }]) => url)).toEqual(['a.pdf.jpg', 'a.pdf'])
  })
})

describe('who may see the book', () => {
  const choices = () => deps.createUpload.mock.calls.map(([{ is_private }]) => is_private)

  it('is told with the upload, for the files chosen at that moment', async () => {
    queue.add([pdf('a.pdf')])
    queue.add([pdf('b.pdf'), pdf('c.pdf')], true)
    queue.add([pdf('d.pdf')], false)
    await seconds(5)
    expect(choices()).toEqual([false, true, true, false])
    expect(queue.getSnapshot().items.map(({ isPrivate }) => isPrivate)).toEqual(choices())
  })

  it('stays when trying again', async () => {
    deps.createUpload.mockRejectedValueOnce(failure(400, 'bad_request'))
    queue.add([pdf('a.pdf')], true)
    await seconds(1)
    only('failed')
    queue.retry(1)
    await seconds(5)
    only('done')
    expect(choices()).toEqual([true, true])
  })

  it('is the last choice when the same file is chosen again after it failed', async () => {
    // Its PDF was sent already, with the first choice.
    deps.completeUpload.mockRejectedValue(failure(500, 'internal_error'))
    queue.add([pdf('a.pdf')])
    await seconds(60)
    only('failed')
    deps.completeUpload.mockImplementation(async (id) => result(id))
    queue.add([pdf('a.pdf')], true)
    await seconds(5)
    only('done')
    expect(choices()).toEqual([false, true])
    expect(deps.completeUpload.mock.lastCall![0]).toBe('a.pdf#2')
    expect(queue.getSnapshot().items[0]!.isPrivate).toBe(true)
  })

  it('is no reason to try again when the file is the private book of somebody else', async () => {
    deps.completeUpload.mockRejectedValue(failure(422, 'duplicate_hidden'))
    queue.add([pdf('a.pdf')])
    await seconds(60)
    expect(only('failed')).toMatchObject({ retryable: false, message: 'Pesan duplicate_hidden' })
    expect(deps.completeUpload).toHaveBeenCalledTimes(1)
  })
})

describe('results', () => {
  it('tells duplicates and missing covers apart', async () => {
    deps.completeUpload
      .mockResolvedValueOnce(result('a', { status: 'skipped_duplicate' }))
      .mockResolvedValueOnce(result('b', { cover_status: 'invalid' }))
    queue.add([pdf('a.pdf'), pdf('b.pdf')])
    await seconds(1)
    expect(states()).toMatchObject([
      { duplicate: true },
      { duplicate: false, withoutCover: true },
    ])
    expect(deps.onCreated).toHaveBeenCalledTimes(1)
  })

  it('keeps going when one file fails', async () => {
    deps.readFirstPage.mockRejectedValueOnce(passwordError())
    queue.add([pdf('locked.pdf'), new File(['x'], 'note.txt'), pdf('empty.pdf', 0), pdf('ok.pdf')])
    await seconds(1)
    expect(steps()).toEqual(['failed', 'failed', 'failed', 'done'])
    expect(states().slice(0, 3)).toMatchObject(Array(3).fill({ retryable: false }))
    expect(deps.createUpload).toHaveBeenCalledTimes(1)
  })

  it.each(['password_protected', 'invalid_pdf', 'pdf_too_complex'])(
    'does not offer to retry %s',
    async (code) => {
      deps.completeUpload.mockRejectedValue(failure(422, code))
      queue.add([pdf('a.pdf')])
      await seconds(1)
      expect(only('failed').retryable).toBe(false)
      expect(deps.completeUpload).toHaveBeenCalledTimes(1)
    },
  )

  it('refuses huge files before reading them, with the limit of the server', async () => {
    const huge = pdf('huge.pdf')
    Object.defineProperty(huge, 'size', { value: 600 * 1024 ** 2 })
    deps.createUpload.mockRejectedValue(
      failure(413, 'payload_too_large', { details: { max_bytes: 100 * 1024 ** 2 } }),
    )
    const next = pdf('next.pdf')
    Object.defineProperty(next, 'size', { value: 200 * 1024 ** 2 })
    queue.add([huge, next])
    await seconds(1)
    expect(states()).toMatchObject(Array(2).fill({ message: 'Terlalu besar. Batasnya 100 MB.' }))
    expect(deps.readFirstPage).not.toHaveBeenCalled()
    expect(deps.createUpload).toHaveBeenCalledTimes(1)
  })

  it('uploads without a cover if the cover cannot be drawn or sent', async () => {
    deps.readFirstPage.mockRejectedValueOnce(disconnectedError()).mockResolvedValue(NOTHING)
    queue.add([pdf('a.pdf')])
    await seconds(10)
    expect(deps.createUpload.mock.calls[0]![0]).not.toHaveProperty('cover')

    deps.readFirstPage.mockResolvedValue({ cover: new Blob(['jpeg']), text: '' })
    deps.put.mockImplementation(async ({ url }) => {
      if (url.endsWith('.jpg')) throw disconnectedError()
    })
    queue.add([pdf('b.pdf')])
    await seconds(1)
    expect(steps()).toEqual(['done', 'done'])
  })

  it('names files so that the server accepts them', async () => {
    queue.add([pdf('x'.repeat(300) + '.PDF'), pdf('tanpa-ekstensi'), pdf('.pdf')])
    await seconds(2)
    const names = deps.createUpload.mock.calls.map(([{ filename }]) => filename)
    expect(names).toEqual(['x'.repeat(251) + '.pdf', 'tanpa-ekstensi.pdf', 'Tanpa judul.pdf'])
  })
})

describe('temporary failures', () => {
  it('sends the file again in a new session, then offers a retry', async () => {
    deps.readFirstPage.mockResolvedValue(NOTHING)
    deps.put.mockRejectedValue(disconnectedError())
    queue.add([pdf('a.pdf')])
    await seconds(60)
    expect(only('failed').retryable).toBe(true)
    expect([deps.createUpload, deps.put].map((fn) => fn.mock.calls.length)).toEqual([4, 4])

    deps.put.mockResolvedValue()
    queue.retryFailed()
    await seconds(1)
    only('done')
    expect(deps.readFirstPage).toHaveBeenCalledTimes(1)
  })

  it('says that it tries again, and why', async () => {
    deps.put.mockRejectedValue(disconnectedError())
    deps.readFirstPage.mockResolvedValue(NOTHING)
    queue.add([pdf('a.pdf')])
    await seconds(1)
    expect(only('retrying')).toMatchObject({ loaded: 0, disconnected: true })
    queue.cancel(1)
    await seconds(1)
    only('cancelled')

    deps.put.mockResolvedValue()
    deps.completeUpload.mockRejectedValueOnce(failure(502, 'unknown_error'))
    queue.retry(1)
    await seconds(1)
    expect(only('retrying')).toMatchObject({ loaded: 10, disconnected: false })
    await seconds(5)
    only('done')
  })

  it('does not blame the connection when the storage refuses the file', async () => {
    deps.put.mockRejectedValue(storageError(403))
    queue.add([pdf('a.pdf')])
    await seconds(60)
    expect(only('failed')).toMatchObject({ retryable: true, message: /menolak.*403/ })
  })

  it('sends a cover twice before giving up on it', async () => {
    let covers = 0
    deps.put.mockImplementation(async ({ url }) => {
      if (url.endsWith('.jpg') && (covers += 1) === 1) throw disconnectedError()
    })
    queue.add([pdf('a.pdf')])
    await seconds(1)
    only('done')
    expect(covers).toBe(2)
    expect(deps.createUpload).toHaveBeenCalledTimes(1)
  })

  it('says so when the chosen file is gone', async () => {
    const file = pdf('a.pdf')
    deps.readFirstPage.mockResolvedValue(NOTHING)
    deps.put.mockRejectedValue(disconnectedError())
    file.slice = () => ({ arrayBuffer: () => Promise.reject(new Error('gone')) }) as unknown as Blob
    queue.add([file])
    await seconds(1)
    expect(only('failed')).toMatchObject({ retryable: false, message: /tidak bisa dibaca/ })
  })

  it('completes again without sending the file again', async () => {
    deps.completeUpload
      .mockRejectedValueOnce(failure(500, 'internal_error'))
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(failure(409, 'upload_incomplete'))
    queue.add([pdf('a.pdf')])
    await seconds(60)
    only('done')
    expect(pdfPuts()).toHaveLength(1)
    expect(new Set(deps.completeUpload.mock.calls.map(([id]) => id)).size).toBe(1)
  })

  it('starts over once when the session is gone', async () => {
    deps.completeUpload
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(failure(404, 'not_found'))
      .mockResolvedValueOnce(result('a', { status: 'skipped_duplicate' }))
    queue.add([pdf('a.pdf')])
    await seconds(60)
    expect(only('done').duplicate).toBe(true)
    expect(pdfPuts()).toHaveLength(2)

    deps.completeUpload.mockRejectedValue(failure(404, 'not_found'))
    queue.add([pdf('b.pdf')])
    await seconds(60)
    expect(steps()).toEqual(['done', 'failed'])
    expect(pdfPuts()).toHaveLength(4)
  })
})

describe('waiting', () => {
  it('pauses everything for Retry-After instead of failing', async () => {
    deps.createUpload.mockRejectedValueOnce(failure(429, 'rate_limited', { retryAfterSeconds: 40 }))
    queue.add([pdf('a.pdf'), pdf('b.pdf')])
    await seconds(30)
    expect(queue.getSnapshot().hold).toMatchObject({ reason: 'limit' })
    expect(deps.completeUpload.mock.calls.length + deps.createUpload.mock.calls.length).toBeLessThan(3)
    await seconds(12)
    expect(steps()).toEqual(['done', 'done'])
    expect(queue.getSnapshot().hold).toBeNull()
  })

  it('waits for the connection', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    queue.add([pdf('a.pdf')])
    await seconds(600)
    expect(queue.getSnapshot().hold).toEqual({ reason: 'offline' })
    expect(deps.createUpload).not.toHaveBeenCalled()
    online.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await seconds(1)
    only('done')
  })

  it('waits for the same admin to sign in again, and asks nothing meanwhile', async () => {
    deps.completeUpload.mockImplementationOnce(async () => {
      signedIn = false
      throw failure(401, 'unauthorized')
    })
    queue.add([pdf('a.pdf'), pdf('b.pdf')])
    await seconds(600)
    expect(queue.getSnapshot().hold).toEqual({ reason: 'session' })
    expect(deps.completeUpload).toHaveBeenCalledTimes(1)
    signedIn = true
    queue.resume()
    await seconds(1)
    expect(steps()).toEqual(['done', 'done'])
    expect(pdfPuts()).toHaveLength(2)
  })
})

describe('an answer to a request from before signing in again', () => {
  it.each(['unauthorized', 'session_changed'])('ignores %s and asks again', async (code) => {
    deps.completeUpload.mockImplementationOnce(async () => {
      await later(5000)
      throw failure(401, code)
    })
    queue.add([pdf('a.pdf'), pdf('b.pdf')])
    await seconds(1)
    queue.resume()
    await seconds(10)
    expect(steps()).toEqual(['done', 'done'])
    expect(queue.getSnapshot().hold).toBeNull()
    expect(pdfPuts()).toHaveLength(2)
  })
})

it('stops everything when the user is no admin any more', async () => {
  deps.completeUpload.mockRejectedValueOnce(failure(403, 'forbidden'))
  queue.add(Array.from({ length: 6 }, (_, index) => pdf(`${index}.pdf`)))
  await seconds(60)
  expect(states()).toEqual(
    Array(6).fill({ step: 'failed', retryable: false, message: expect.stringMatching(/tidak lagi boleh mengunggah/) }),
  )
  expect(deps.onForbidden).toHaveBeenCalledTimes(1)
  expect(deps.completeUpload).toHaveBeenCalledTimes(1)
})

describe('cancelling', () => {
  it('stops a file at any point before the server processes it', async () => {
    queue.add([pdf('a.pdf'), pdf('b.pdf'), pdf('c.pdf'), pdf('d.pdf')])
    await vi.advanceTimersByTimeAsync(150)
    queue.cancelAll()
    await seconds(5)
    expect(steps()).toEqual(Array(4).fill('cancelled'))
    expect(deps.completeUpload).not.toHaveBeenCalled()
    expect(deps.createUpload).toHaveBeenCalledTimes(3)

    queue.retry(1)
    await seconds(1)
    expect(steps()[0]).toBe('done')
  })

  it('cannot take back a book that is being saved', async () => {
    deps.completeUpload.mockImplementation(async (id) => {
      await later(5000)
      return result(id)
    })
    queue.add([pdf('a.pdf')])
    await seconds(1)
    only('processing')
    queue.cancelAll()
    await seconds(6)
    only('done')
  })
})

it('skips files that are already listed, and retries them if they failed', async () => {
  deps.completeUpload.mockRejectedValueOnce(failure(400, 'bad_request'))
  queue.add([pdf('a.pdf'), pdf('b.pdf')])
  await seconds(1)
  expect(steps()).toEqual(['failed', 'done'])
  expect(queue.add([pdf('a.pdf'), pdf('b.pdf'), pdf('c.pdf')])).toBe(1)
  await seconds(1)
  expect(steps()).toEqual(['done', 'done', 'done'])
  queue.clearFinished()
  expect(queue.getSnapshot().items).toEqual([])
})

it('reads a failed file from the new selection, even if a retry makes no sense', async () => {
  const gone = pdf('a.pdf')
  gone.slice = () => ({ arrayBuffer: () => Promise.reject(new Error('gone')) }) as unknown as Blob
  deps.put.mockRejectedValueOnce(disconnectedError()).mockRejectedValueOnce(disconnectedError())
  deps.put.mockRejectedValueOnce(disconnectedError())
  queue.add([gone])
  await seconds(1)
  expect(only('failed')).toMatchObject({ retryable: false, message: /pilih lagi/ })
  const fresh = pdf('a.pdf')
  expect(queue.add([fresh])).toBe(0)
  await seconds(1)
  only('done')
  expect(queue.getSnapshot().items).toHaveLength(1)
  expect(deps.put.mock.calls.at(-1)![1]).toBe(fresh)
})

it('lists identical files of one selection once', async () => {
  expect(queue.add([pdf('a.pdf'), pdf('b.pdf'), pdf('a.pdf'), pdf('a.pdf')])).toBe(2)
  await seconds(1)
  expect(steps()).toEqual(['done', 'done'])
})
