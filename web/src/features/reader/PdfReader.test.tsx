import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReaderPanel, type PageOverlayContext } from '.'
import { PdfReader, type PdfReaderProps } from './PdfReader'
import { HttpError, openPdf } from './pdf/source'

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
function fakeTask(
  numPages: number,
  outline: { title: string; page: number }[] = [],
  size = { width: 600, height: 800 },
) {
  const getPage = async (page: number) => ({
    userUnit: 1,
    getViewport: ({ scale }: { scale: number }) => ({
      width: size.width * scale,
      height: size.height * scale,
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
    await waitFor(() => expect(onLoad).toHaveBeenCalled())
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

  it('keeps the pages between both ends of a selection, up to a limit', async () => {
    await open({ initialPage: 10 })
    const pageElement = (n: number) => document.querySelector(`[data-page-number="${n}"]`)!
    const select = (from: number, to: number) => {
      document.getSelection()!.setBaseAndExtent(pageElement(from), 0, pageElement(to), 1)
      act(() => void document.dispatchEvent(new Event('selectionchange')))
    }
    select(9, 9)
    const field = screen.getByRole('textbox', { name: /Lompat ke halaman/ })
    const goTo = (page: number) => {
      act(() => field.focus())
      fireEvent.change(field, { target: { value: String(page) } })
      fireEvent.submit(field)
    }
    goTo(13)
    expect(mountedPages()).toEqual([9, 12, 13, 14])
    select(9, 13)
    expect(mountedPages()).toEqual([9, 10, 11, 12, 13, 14])
    select(9, 14)
    expect(mountedPages()).toEqual([9, 12, 13, 14])
    document.getSelection()!.removeAllRanges()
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
    // Reported in an effect, which runs after the message has appeared.
    await waitFor(() => expect(onError).toHaveBeenCalled())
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

  it('takes the warning back when the missing parts arrive, and reports an ended session', async () => {
    const onError = vi.fn()
    await open({ onError })
    const { onRangeError, onRangesRecovered } = vi.mocked(openPdf).mock.lastCall![2]
    act(() => onRangeError(new HttpError(503)))
    expect(onError).not.toHaveBeenCalled()
    act(onRangesRecovered)
    expect(screen.queryByRole('button', { name: 'Muat ulang' })).toBeNull()
    act(() => onRangeError(new HttpError(401)))
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 401 }))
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

  it('stops offering the way back once pages were turned, by button, key or swipe', async () => {
    const turns: Record<string, () => void> = {
      button: () => fireEvent.click(screen.getByRole('button', { name: 'Halaman berikutnya' })),
      key: () => fireEvent.keyDown(document.body, { key: 'ArrowRight' }),
      swipe: () => {
        for (const [type, clientX] of [
          ['touchstart', 600],
          ['touchend', 400],
        ] as const) {
          const event = new Event(type, { bubbles: true, cancelable: true })
          const touches = [{ clientX, clientY: 300 }]
          Object.assign(event, { touches: type === 'touchend' ? [] : touches })
          fireEvent(documentRegion(), Object.assign(event, { changedTouches: touches }))
        }
      },
    }
    const back = () => screen.queryByRole('button', { name: 'Kembali ke hlm. 1' })
    for (const [name, turn] of Object.entries(turns)) {
      await open()
      const field = screen.getByRole('textbox', { name: /Lompat ke halaman/ })
      fireEvent.change(field, { target: { value: '100' } })
      fireEvent.blur(field)
      turn()
      expect(back(), name).toBeTruthy()
      turn()
      turn()
      expect(back(), name).toBeNull()
      cleanup()
    }
  })

  it('keeps one panel open at a time where two would leave no room for the page', async () => {
    vi.mocked(openPdf).mockImplementation(async () => fakeTask(320, outline) as never)
    const Notes = () => {
      const [shown, setShown] = useState(false)
      return (
        <>
          <button onClick={() => setShown(true)}>Anotasi</button>
          <ReaderPanel open={shown} onClose={() => setShown(false)} title="Catatan" side="right">
            Isi
          </ReaderPanel>
        </>
      )
    }
    const openBoth = async () => {
      await open({ children: <Notes /> })
      fireEvent.click(await screen.findByRole('button', { name: 'Daftar isi' }))
      fireEvent.click(screen.getByRole('button', { name: 'Anotasi' }))
    }
    await openBoth()
    expect(screen.getByRole('region', { name: 'Catatan' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Daftar isi' })).toBeTruthy()
    cleanup()

    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 72rem)',
      addEventListener() {},
      removeEventListener() {},
    }))
    await openBoth()
    expect(screen.getByRole('region', { name: 'Catatan' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Daftar isi' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Daftar isi' }))
    expect(screen.getByRole('region', { name: 'Daftar isi' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Catatan' })).toBeNull()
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

const fingers = (type: string, distance: number) => {
  const touches = [195 - distance / 2, 195 + distance / 2].map((clientX) => ({
    clientX,
    clientY: 400,
  }))
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { touches: type === 'touchend' ? [] : touches, changedTouches: touches })
  fireEvent(documentRegion(), event)
}

describe('pages so large that fitting them needs less than 25%', () => {
  const width = () =>
    parseInt(document.querySelector<HTMLElement>('[data-page-number="1"]')!.style.width)
  const view = (clientWidth: number, clientHeight: number) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(clientWidth)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(clientHeight)
    const size = { width: 2480, height: 3508 }
    vi.mocked(openPdf).mockImplementation(async () => fakeTask(3, [], size) as never)
  }

  it('follows the fingers from the first movement, in both directions', async () => {
    setCompact(true)
    view(390, 800)
    await open()
    expect(width()).toBe(390)
    fingers('touchstart', 100)
    fingers('touchmove', 110)
    expect(width()).toBeCloseTo(429, -1)
    fingers('touchmove', 200)
    expect(width()).toBeCloseTo(780, -1)
    fingers('touchend', 200)
    fingers('touchstart', 200)
    fingers('touchmove', 110)
    expect(width()).toBeCloseTo(429, -1)
    fingers('touchmove', 20) // no further than the smallest zoom
    const smallest = width()
    expect(smallest).toBeLessThanOrEqual(390)
    fingers('touchend', 20)
    fireEvent.wheel(documentRegion(), { deltaY: 50, ctrlKey: true })
    expect(width()).toBe(smallest)
    fireEvent.wheel(documentRegion(), { deltaY: -20, ctrlKey: true })
    expect(width()).toBeCloseTo(smallest * Math.exp(0.1), -1)
  })

  it('zooms out to the whole page with the button, and no further', async () => {
    view(1000, 800)
    await open()
    const wholePage = width()
    const zoomOut = screen.getByRole<HTMLButtonElement>('button', { name: 'Perkecil' })
    expect(zoomOut.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Perbesar' }))
    expect(width()).toBe(826)
    fireEvent.click(zoomOut)
    expect(width()).toBe(wholePage)
    expect(zoomOut.disabled).toBe(true)

    // Saved as a number: another book must not open at that size.
    vi.mocked(openPdf).mockImplementation(async () => fakeTask(3) as never)
    cleanup()
    await open()
    expect(width()).toBe(200)
  })
})

describe('PdfReader on phones', () => {
  beforeEach(() => setCompact(true))

  it('pinches out to the fitted page and no further, ready for a double tap', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390)
    await open()
    const width = () =>
      parseInt(document.querySelector<HTMLElement>('[data-page-number="1"]')!.style.width)
    fingers('touchstart', 100)
    fingers('touchmove', 250)
    expect(width()).toBeCloseTo(975, -1)
    fingers('touchend', 250)
    for (let count = 0; count < 2; count++) {
      fingers('touchstart', 250)
      fingers('touchmove', 40)
      expect(width()).toBe(390)
      fingers('touchend', 40)
      expect(width()).toBe(390)
    }

    const doubleTap = () => {
      for (const type of ['touchstart', 'touchend', 'touchstart', 'touchend']) {
        const touches = [{ clientX: 195, clientY: 400 }]
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.assign(event, { touches: type === 'touchend' ? [] : touches })
        fireEvent(documentRegion(), Object.assign(event, { changedTouches: touches }))
      }
    }
    doubleTap()
    expect(width()).toBe(780)
    doubleTap()
    expect(width()).toBe(390)
  })

  it('enlarges a page that is smaller than the fitted one from its own size', async () => {
    localStorage.setItem('agam.reader.preferences', JSON.stringify({ zoom: 0.25 }))
    await open()
    const width = () =>
      parseInt(document.querySelector<HTMLElement>('[data-page-number="1"]')!.style.width)
    expect(width()).toBe(200)
    fingers('touchstart', 100)
    fingers('touchmove', 101)
    expect(width()).toBe(202)
    fingers('touchmove', 50) // not smaller than it was
    expect(width()).toBe(200)
    fingers('touchend', 50)
    expect(width()).toBe(200)

    fingers('touchstart', 100)
    fingers('touchmove', 200)
    expect(width()).toBe(400)
    fingers('touchend', 200)
    expect(width()).toBe(400)
  })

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

  it('offers taps on a page to the caller first', async () => {
    const onPageTap = vi.fn(() => true)
    await open({ onPageTap })
    const chrome = document.querySelector<HTMLElement>('.agam-chrome')!
    const scroller = screen.getByRole('region', { name: 'Isi dokumen' })
    fireEvent.click(scroller, { clientX: 500, clientY: 212, detail: 1 })
    expect(onPageTap).toHaveBeenCalledWith(expect.objectContaining({ page: 1, x: 0.5 }))
    expect(chrome.dataset.visible).toBe('true')
    onPageTap.mockReturnValue(false)
    fireEvent.click(scroller, { clientX: 500, clientY: 212, detail: 1 })
    expect(chrome.dataset.visible).toBe('false')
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

describe('the pages in view', () => {
  const scroller = () => screen.getByRole('region', { name: 'Isi dokumen' })
  const key = (name: string) => fireEvent.keyDown(document.body, { key: name })

  it.each([
    ['whole pages on a wide screen', false],
    ['pages as wide as a phone', true],
  ])('are told once for each change: %s', async (_, compact) => {
    setCompact(compact)
    const onPagesShown = vi.fn()
    const { unmount } = await open({ initialPage: 3, onPagesShown })
    const shown = () => onPagesShown.mock.calls.map(([pages]) => (pages as number[]).join())
    await waitFor(() => expect(shown().at(-1)).toBe('3'))
    onPagesShown.mockClear()
    key('ArrowRight')
    key('End')
    key('Home')
    expect(shown()).toEqual(['4', '320', '1'])
    fireEvent.scroll(scroller(), { target: { scrollTop: 20 } })
    expect(shown()).toHaveLength(3)
    unmount()
    expect(shown().at(-1)).toBe('')
  })

  it('tells when the user scrolls, not when the reader does', async () => {
    const onUserScroll = vi.fn()
    await open({ initialPage: 3, onUserScroll })
    key('ArrowRight')
    fireEvent.scroll(scroller())
    expect(onUserScroll).not.toHaveBeenCalled()
    fireEvent.scroll(scroller(), { target: { scrollTop: scroller().scrollTop + 40 } })
    expect(onUserScroll).toHaveBeenCalledOnce()
  })
})
