import type { Box } from './data'
import './sampul.css'

/** Huruf isi PDF contoh; `findText` baru tepat setelah ini selesai dimuat. */
export const bookFontReady = Promise.all([
  document.fonts.load('16px Literata'),
  document.fonts.load('italic 16px Literata'),
])

const ruler = document.createElement('canvas').getContext('2d')

/**
 * Letak batas huruf menurut huruf bukunya. Lapisan teks pdf.js memakai huruf pengganti yang hanya
 * disamakan lebarnya per potongan, jadi `getClientRects` di tengah potongan meleset beberapa piksel.
 */
function edgeOf(node: Node, offset: number): number | null {
  const text = node.textContent ?? ''
  const rect = node.nodeType === Node.TEXT_NODE && node.parentElement?.getBoundingClientRect()
  if (!rect || !ruler || !text) return null
  ruler.font = '16px Literata'
  const ratio = ruler.measureText(text.slice(0, offset)).width / ruler.measureText(text).width
  return rect.left + ratio * rect.width
}

const pageBox = (page: Element) => page.getBoundingClientRect()

/** Kotak per baris: potongan teks PDF di baris yang sama digabung supaya tidak bertumpuk. */
function boxesOn(page: Element, range: Range): Box[] {
  const area = pageBox(page)
  const rects = [...range.getClientRects()]
    .filter((rect) => rect.width > 1 && rect.height > 1 && rect.height < area.height / 4)
    .filter((rect) => {
      const middle = rect.top + rect.height / 2
      return middle > area.top && middle < area.bottom
    })
    .sort((a, b) => a.top - b.top || a.left - b.left)
  const lines: { left: number; right: number; top: number; bottom: number }[] = []
  for (const rect of rects) {
    const middle = rect.top + rect.height / 2
    const line = lines.find((other) => middle > other.top && middle < other.bottom)
    if (!line) {
      lines.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom })
      continue
    }
    line.left = Math.min(line.left, rect.left)
    line.right = Math.max(line.right, rect.right)
    line.top = Math.min(line.top, rect.top)
    line.bottom = Math.max(line.bottom, rect.bottom)
  }
  const first = lines[0]
  const last = lines.at(-1)
  if (first && page.contains(range.startContainer)) {
    first.left = edgeOf(range.startContainer, range.startOffset) ?? first.left
  }
  if (last && page.contains(range.endContainer)) {
    last.right = edgeOf(range.endContainer, range.endOffset) ?? last.right
  }
  return lines.map((line) => ({
    // Satu piksel longgar di kiri dan kanan supaya goresan huruf paling tepi ikut tertutup.
    x: (line.left - 1 - area.left) / area.width,
    y: (line.top - area.top) / area.height,
    width: (line.right - line.left + 2) / area.width,
    height: (line.bottom - line.top) / area.height,
  }))
}

export interface SelectedText {
  page: number
  text: string
  boxes: Box[]
}

/** Seleksi di dalam reader; hanya bagian di halaman tempat seleksi dimulai. */
export function readSelection(): SelectedText | null {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  const start = range.startContainer
  const element = start instanceof Element ? start : start.parentElement
  const page = element?.closest<HTMLElement>('[data-page-number]')
  const text = selection.toString().replace(/\s+/g, ' ').trim()
  if (!page || !text) return null
  const boxes = boxesOn(page, range)
  return boxes.length > 0 ? { page: Number(page.dataset.pageNumber), text, boxes } : null
}

/** Letak sebuah kutipan di lapisan teks; spasi dan pergantian baris diabaikan. */
export function findText(textLayer: HTMLElement, quote: string): Box[] {
  const page = textLayer.closest('[data-page-number]')
  if (!page) return []
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT)
  const letters: { node: Node; offset: number }[] = []
  let all = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    ;[...(node.textContent ?? '')].forEach((letter, offset) => {
      if (/\s/.test(letter)) return
      all += letter
      letters.push({ node, offset })
    })
  }
  const wanted = quote.replace(/\s+/g, '')
  const from = all.indexOf(wanted)
  if (from < 0) return []
  const range = document.createRange()
  const last = letters[from + wanted.length - 1]
  range.setStart(letters[from].node, letters[from].offset)
  range.setEnd(last.node, last.offset + 1)
  return boxesOn(page, range)
}
