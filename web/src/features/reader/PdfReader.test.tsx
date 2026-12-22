import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageOverlayContext } from '.'
import { PdfReader, type PdfReaderProps } from './PdfReader'
import { openPdf } from './pdf/source'

// The default of 1 s is tight for the first render on a busy machine.
configure({ asyncUtilTimeout: 4000 })

vi.mock('./pdf/pdfjs', () => ({
  loadPdfjs: async () => ({
    PasswordResponses: { INCORRECT_PASSWORD: 2 },
    TextLayer: class {
      textContentItemsStr = ['Halo']
      render = async () => {}
      cancel() {}
    },
  }),
}))
vi.mock('./pdf/source', async (original) => ({ ...(await original()), openPdf: vi.fn() }))

const renders: { page: number; cancel: ReturnType<typeof vi.fn> }[] = []
const destroy = vi.fn(async () => {})

/** A document whose page renders never finish, so every one that is dropped must be cancelled. */
function fakeTask(numPages: number) {
  const getPage = async (page: number) => ({
    userUnit: 1,
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    streamTextContent: () => null,
    render: () => {
      const cancel = vi.fn()
      renders.push({ page, cancel })
      return { promise: new Promise(() => {}), cancel }
    },
    cleanup: () => true,
  })
  const doc = { numPages, getPage, getOutline: async () => null }
  return { promise: Promise.resolve(doc), destroy }
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly notify: () => void
      constructor(notify: () => void) {
        this.notify = notify
      }
      observe() {
        this.notify()
      }
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
  vi.mocked(openPdf).mockImplementation(async () => fakeTask(320) as never)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.mocked(openPdf).mockReset()
  destroy.mockClear()
  renders.length = 0
  localStorage.clear()
})

const mountedPages = () =>
  [...document.querySelectorAll<HTMLElement>('[data-page-number]')].map((element) =>
    Number(element.dataset.pageNumber),
  )

async function open(props: Partial<PdfReaderProps> = {}) {
  const view = render(
    <StrictMode>
      <PdfReader src="/a.pdf" {...props} />
    </StrictMode>,
  )
  await screen.findByRole('region', { name: 'Isi dokumen' })
  return view
}

describe('PdfReader', () => {
  it('mounts only the pages around the current one and reports page changes', async () => {
    const onPageChange = vi.fn()
    const onLoad = vi.fn()
    await open({ initialPage: 999, onPageChange, onLoad })
    expect(onLoad).toHaveBeenCalledExactlyOnceWith({ page: 320, pageCount: 320 })
    expect(onPageChange).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'Home' })
    expect(mountedPages()).toEqual([1, 2])
    expect(onPageChange.mock.calls).toEqual([[1, 320]])

    const field = screen.getByRole('textbox', { name: /Lompat ke halaman/ })
    act(() => field.focus())
    for (const value of ['', 'abc']) {
      fireEvent.change(field, { target: { value } })
      fireEvent.submit(field)
      expect(document.activeElement).toBe(field)
    }
    fireEvent.change(field, { target: { value: '150' } })
    fireEvent.submit(field)
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Isi dokumen' }))
    expect(mountedPages()).toEqual([149, 150, 151])
    expect(onPageChange).toHaveBeenLastCalledWith(150, 320)
  })

  it('cancels renders of pages that leave the view', async () => {
    await open()
    await waitFor(() => expect(renders.map((task) => task.page)).toContain(1))
    const stale = [...renders]
    fireEvent.keyDown(document.body, { key: 'End' })
    for (const task of stale) expect(task.cancel).toHaveBeenCalled()
  })

  it('gives the overlay slot the page box and the text layer', async () => {
    let last: PageOverlayContext | undefined
    await open({
      renderPageOverlay: (context) => {
        if (context.pageNumber === 1) last = context
        return <i data-testid={`overlay-${context.pageNumber}`} />
      },
    })
    await waitFor(() => expect(last?.textLayerStatus).toBe('ready'))
    expect(last!.width).toBe(Math.floor(600 * last!.scale))
    expect(last!.viewport.width).toBeCloseTo(600 * last!.scale)
    const page = screen.getByTestId('overlay-1').closest('[data-page-number="1"]')
    expect(page?.contains(last!.textLayer)).toBe(true)
  })

  it('closes the old document when src changes and when unmounting', async () => {
    const { rerender, unmount } = await open()
    destroy.mockClear()
    rerender(<PdfReader src="/b.pdf" />)
    expect(destroy).toHaveBeenCalled()
    await waitFor(() => expect(vi.mocked(openPdf).mock.lastCall?.[1]).toBe('/b.pdf'))
    const { signal } = vi.mocked(openPdf).mock.lastCall![2]
    unmount()
    expect(signal.aborted).toBe(true)
  })

  it('offers a retry, and keeps the caller’s controls, when opening fails', async () => {
    vi.mocked(openPdf).mockRejectedValue(new TypeError('Failed to fetch'))
    const onError = vi.fn()
    render(<PdfReader src="/a.pdf" onError={onError} toolbarStart={<a href="/">Kembali</a>} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Gagal memuat PDF')
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'network' }))
    expect(screen.getByRole('link', { name: 'Kembali' })).toBeTruthy()

    vi.mocked(openPdf).mockImplementation(async () => fakeTask(3) as never)
    fireEvent.click(screen.getByRole('button', { name: 'Coba lagi' }))
    expect(await screen.findByRole('region', { name: 'Isi dokumen' })).toBeTruthy()
  })

  it('warns when part of an open document cannot be downloaded, and reopens at the same page', async () => {
    const onLoad = vi.fn()
    await open({ onLoad })
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    act(() => vi.mocked(openPdf).mock.lastCall![2].onRangeError(new TypeError('Failed to fetch')))
    fireEvent.click(screen.getByRole('button', { name: 'Muat ulang' }))
    await waitFor(() => expect(onLoad).toHaveBeenLastCalledWith({ page: 2, pageCount: 320 }))
    expect(screen.queryByRole('button', { name: 'Muat ulang' })).toBeNull()
  })
})
