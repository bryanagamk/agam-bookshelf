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
vi.mock('./pdf/source', async (original) => ({
  ...(await original()),
  openPdf: vi.fn(),
}))

const renders: { page: number; cancel: ReturnType<typeof vi.fn> }[] = []
const destroy = vi.fn(async () => {})

/** A document whose page renders never finish, so every one that is dropped must be cancelled. */
function fakeTask(numPages: number, outline: { title: string; page: number }[] = []) {
  const getPage = async (page: number) => ({
    userUnit: 1,
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale,
      height: 800 * scale,
    }),
    streamTextContent: () => null,
    render: () => {
      const cancel = vi.fn()
      renders.push({ page, cancel })
      return { promise: new Promise(() => {}), cancel }
    },
    cleanup: () => true,
  })
  const doc = {
    numPages,
    getPage,
    getPageIndex: async () => 0,
    getOutline: async () =>
      outline.map(({ title, page }) => ({
        title,
        dest: [page - 1, { name: 'Fit' }],
        items: [],
      })),
  }
  return { promise: Promise.resolve(doc), destroy }
}

/** Phones get other controls; both layouts are chosen by a width query. */
function setCompact(compact: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: compact && query.includes('width < 48rem'),
    addEventListener() {},
    removeEventListener() {},
  }))
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly notify: (entries: []) => void
      constructor(notify: (entries: []) => void) {
        this.notify = notify
      }
      observe() {
        this.notify([])
      }
      unobserve() {}
      disconnect() {}
    },
  )
  setCompact(false)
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
    expect(onLoad).toHaveBeenCalledExactlyOnceWith({
      page: 320,
      pageCount: 320,
    })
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

const outline = [
  { title: 'Bab 1', page: 5 },
  { title: 'Bab 2', page: 90 },
]
const controls = () => screen.getByRole('group', { name: 'Kontrol pembaca' })
const documentRegion = () => screen.getByRole('region', { name: 'Isi dokumen' })
const readerTheme = () => document.querySelector<HTMLElement>('.agam-reader')!.dataset.readerTheme

describe('PdfReader on wide screens', () => {
  it('lists the chapters with their page, marks the current one and offers the way back', async () => {
    vi.mocked(openPdf).mockImplementation(async () => fakeTask(320, outline) as never)
    await open({ initialPage: 40, title: 'Laut Bercerita' })
    expect(controls().textContent).toContain('Laut Bercerita')
    fireEvent.click(await screen.findByRole('button', { name: 'Daftar isi' }))
    const current = await screen.findByRole('button', {
      name: 'Bab 1, halaman 5',
      current: true,
    })
    expect(current).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Bab 2, halaman 90' }))
    await waitFor(() => expect(mountedPages()).toContain(90))
    fireEvent.click(screen.getByRole('button', { name: 'Kembali ke hlm. 40' }))
    expect(mountedPages()).toContain(40)
    expect(screen.queryByRole('button', { name: /Kembali ke hlm/ })).toBeNull()
  })

  it('does not offer a way back after turning a page', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Halaman berikutnya' }))
    expect(mountedPages()).toContain(2)
    expect(screen.queryByRole('button', { name: /Kembali ke hlm/ })).toBeNull()
  })

  it('enters focus mode with F and leaves it with Escape', async () => {
    await open()
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(screen.getByRole('button', { name: 'Keluar dari mode fokus' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Mode fokus' })).toBeTruthy()
  })

  it('follows the theme of the app until another one is chosen', async () => {
    await open()
    expect(readerTheme()).toBe('light')
    document.documentElement.dataset.theme = 'dark'
    await waitFor(() => expect(readerTheme()).toBe('dark'))
    fireEvent.click(screen.getByRole('button', { name: 'Tampilan' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Sepia' }))
    expect(readerTheme()).toBe('sepia')
    delete document.documentElement.dataset.theme
  })
})

describe('PdfReader on phones', () => {
  beforeEach(() => setCompact(true))

  it('has no buttons for what is a gesture there', async () => {
    await open()
    for (const name of ['Perbesar', 'Perkecil', 'Halaman berikutnya', 'Halaman sebelumnya']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })

  it('hides the controls on a tap and shows them on the next one', async () => {
    await open()
    expect(controls().dataset.visible).toBe('true')
    fireEvent.click(documentRegion())
    expect(controls().dataset.visible).toBe('false')
    fireEvent.click(documentRegion())
    expect(controls().dataset.visible).toBe('true')
  })

  it('goes to a typed page and back', async () => {
    await open({ initialPage: 12 })
    fireEvent.click(screen.getByRole('button', { name: /Halaman 12 dari 320/ }))
    const field = await screen.findByRole('textbox', {
      name: 'Nomor halaman, 1 sampai 320',
    })
    fireEvent.change(field, { target: { value: '999' } })
    expect(field.getAttribute('aria-invalid')).toBe('true')
    fireEvent.submit(field)
    expect(mountedPages()).toContain(12)
    fireEvent.change(field, { target: { value: '200' } })
    fireEvent.submit(field)
    expect(mountedPages()).toContain(200)
    fireEvent.click(await screen.findByRole('button', { name: 'Kembali ke hlm. 12' }))
    expect(mountedPages()).toContain(12)
  })

  it('moves with the slider and tells its page', async () => {
    await open({ initialPage: 12 })
    const slider = screen.getByRole('slider', { name: 'Halaman' })
    expect(slider.getAttribute('aria-valuetext')).toBe('Halaman 12 dari 320')
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(slider.getAttribute('aria-valuetext')).toBe('Halaman 13 dari 320')
    expect(mountedPages()).toContain(13)
  })

  it('zooms with ctrl + wheel without saving it for the next book', async () => {
    await open()
    const width = () => document.querySelector<HTMLElement>('[data-page-number="1"]')!.style.width
    const before = parseInt(width())
    fireEvent.wheel(documentRegion(), { deltaY: -50, ctrlKey: true })
    expect(parseInt(width())).toBeGreaterThan(before)
    expect(localStorage.getItem('agam.reader.preferences')).toBeNull()
  })
})
