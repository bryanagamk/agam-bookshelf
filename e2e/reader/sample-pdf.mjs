// A PDF of justified text of which the exact place of every word is known.
import { randomBytes } from 'node:crypto'

const WIDTH = 595
const HEIGHT = 842
const LEFT = 72
const LINE_WIDTH = 450
const SIZE = 11

/** Widths of Times-Roman in 1/1000 em (Adobe's metrics of the standard 14 fonts). */
const WIDTHS = {
  a: 444, b: 500, c: 444, d: 500, e: 444, f: 333, g: 500, h: 500, i: 278, j: 278, k: 500, l: 278,
  m: 778, n: 500, o: 500, p: 500, q: 500, r: 333, s: 389, t: 278, u: 500, v: 500, w: 722, x: 500,
  y: 500, z: 444, A: 722, V: 722, W: 944, T: 611, R: 667, I: 333, E: 611, ' ': 250, ',': 250,
  '.': 250, ';': 278, 0: 500, 1: 500,
}
const WORDS =
  'yang jalan pagi buku di ke dan ibu Wawan III illi mimpi panjang gajah qypq fly WAVE 10 a itu, laut. pulang selalu melihat jendela Tuju; AVATAR hujan'.split(
    ' ',
  )
const widthOf = (text) => [...text].reduce((sum, char) => sum + WIDTHS[char], 0) * (SIZE / 1000)

/** Always the same numbers, so that a failure can be repeated. */
function random(seed) {
  let state = seed
  return () => (state = (state * 48271) % 2147483647) / 2147483647
}

/**
 * One page per entry of `pages`: `{ leading, rotate }`, the first in points. Returns the file and,
 * per page, the words in reading order with the place of their ends in em from the left.
 * `title`, in ASCII, goes into the metadata; it also makes the file differ from others.
 * @param {{ leading: number, rotate?: number }[]} pages
 * `padding` makes it larger by that many bytes, which no page needs and nothing can compress.
 * @param {string} [title]
 * @param {number} [padding]
 */
export function samplePdf(pages, title, padding = 0) {
  const next = random(7)
  const objects = [null, '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>']
  const kids = []
  const words = pages.map(({ leading, rotate = 0 }) => {
    const placed = []
    let content = `BT /F1 ${SIZE} Tf\n`
    for (let line = 0; line < 45; line++) {
      const texts = []
      while (widthOf(texts.join(' ')) < LINE_WIDTH - 60) {
        texts.push(WORDS[Math.floor(next() * WORDS.length)])
      }
      const stretch = (LINE_WIDTH - widthOf(texts.join(' '))) / (texts.length - 1)
      const y = 770 - line * leading
      content += `${stretch.toFixed(4)} Tw 1 0 0 1 ${LEFT} ${y} Tm (${texts.join(' ')}) Tj\n`
      let x = LEFT
      for (const text of texts) {
        placed.push({ text, from: x, to: x + widthOf(text) })
        x += widthOf(text) + widthOf(' ') + stretch
      }
    }
    content += 'ET'
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    objects.push(
      `<< /Type /Page /Parent 1 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Rotate ${rotate} ` +
        `/Resources << /Font << /F1 2 0 R >> >> /Contents ${objects.length} 0 R >>`,
    )
    kids.push(`${objects.length} 0 R`)
    return placed
  })
  if (padding > 0) objects.push(`<< /Length ${padding} >>\nstream\n${randomBytes(padding).toString('latin1')}\nendstream`)
  objects[0] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`
  return { pdf: writePdf(objects, title), words }
}

/**
 * The file with these objects, numbered from 1; the first is the root of the page tree. They are
 * strings of which every character is one byte.
 * @param {string[]} pdfObjects
 * @param {string} [title]
 */
export function writePdf(pdfObjects, title) {
  const objects = [...pdfObjects, '<< /Type /Catalog /Pages 1 0 R >>']
  const root = objects.length
  const info = title ? `/Info ${objects.push(`<< /Title (${title}) >>`)} 0 R ` : ''

  let file = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = file.length
    file += `${index + 1} 0 obj\n${object}\nendobj\n`
    return String(offset).padStart(10, '0')
  })
  const table = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  file += offsets.map((offset) => `${offset} 00000 n \n`).join('')
  file += `trailer\n<< /Size ${objects.length + 1} /Root ${root} 0 R ${info}>>\n`
  file += `startxref\n${table}\n%%EOF\n`
  return Buffer.from(file, 'latin1')
}

/** How far the ends of a rect are from those of the word, in em. */
export function errorOf([x, y, w, h], word, rotate = 0) {
  const [from, to] = {
    0: [x, x + w],
    90: [y, y + h],
    180: [1 - x - w, 1 - x],
    270: [1 - y - h, 1 - y],
  }[rotate]
  return Math.max(Math.abs(from * WIDTH - word.from), Math.abs(to * WIDTH - word.to)) / SIZE
}
