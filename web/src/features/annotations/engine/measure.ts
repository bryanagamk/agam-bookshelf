import { inkProfile, splitWords } from './ink'
import type { CharRange, PageText, TextRun } from './pageText'
import { mergeLines, normalizeRects, type Edges, type Rect, type TextBox } from './rects'

/** Direction in which the text of a run is read on screen, in degrees clockwise. */
function angleOf(run: TextRun, layer: HTMLElement): number {
  const own = parseFloat(run.node.parentElement?.style.getPropertyValue('--rotate') ?? '') || 0
  const page = Number(layer.dataset.mainRotation ?? 0)
  return (((own + page) % 360) + 360) % 360
}

const isRightAngle = (angle: number) => angle % 90 === 0
const isVertical = (angle: number) => Math.abs((angle % 180) - 90) < 1

function edgesOf(node: Text, from: number, to: number): Edges[] {
  const range = document.createRange()
  range.setStart(node, from)
  range.setEnd(node, to)
  return [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0)
}

/** Rects of a character range as fractions of the page, one per line. */
export function measureRects({ layer, runs }: PageText, { start, end }: CharRange): Rect[] {
  const page = layer.getBoundingClientRect()
  const boxes: TextBox[] = []
  for (const run of runs) {
    const from = Math.max(0, start - run.start)
    const to = Math.min(run.node.length, end - run.start)
    if (from >= to) continue
    const angle = angleOf(run, layer)
    for (const { left, top, right, bottom } of edgesOf(run.node, from, to)) {
      const box = { left, top, right, bottom, vertical: isVertical(angle) }
      // Ends of a run are exact, pdf.js scales every run to its width in the PDF.
      if (isRightAngle(angle) && (from > 0 || to < run.node.length)) {
        fitToInk(box, run, from, to, angle, layer)
      }
      boxes.push(box)
    }
  }
  return normalizeRects(mergeLines(boxes), page)
}

/** Further than this many line heights from where the text layer has a word is another word. */
const MAX_SHIFT = 1
/**
 * Another font makes a word wider or narrower by a share of its width, plus a bit for its first and
 * last letter (in line heights). A word that differs more than that is another one.
 */
const MAX_WIDTH_CHANGE = { share: 0.12, size: 0.3 }
/** Room around the ink, in line heights: glyphs do not start exactly where their ink does. */
const PADDING = 0.03

/**
 * Text layers use a font of the device instead of the font of the PDF. Within a run its words are
 * therefore up to half a letter off. Moves the ends of `box` to where the words were painted.
 */
function fitToInk(
  box: TextBox,
  { node }: TextRun,
  from: number,
  to: number,
  angle: number,
  layer: HTMLElement,
) {
  const canvas = layer.parentElement?.querySelector('canvas')
  const context = canvas?.getContext('2d')
  const [run] = edgesOf(node, 0, node.length)
  if (!canvas?.width || !context || !run) return
  const page = layer.getBoundingClientRect()
  const { vertical } = box
  const scale = vertical ? canvas.height / page.height : canvas.width / page.width
  const size = vertical ? run.right - run.left : run.bottom - run.top
  const x = Math.floor((run.left - page.left) * scale)
  const y = Math.floor((run.top - page.top) * scale)
  const width = Math.ceil((run.right - run.left) * scale)
  const height = Math.ceil((run.bottom - run.top) * scale)
  if (width < 1 || height < 1) return

  const [low, high] = vertical ? (['top', 'bottom'] as const) : (['left', 'right'] as const)
  const words = [...node.data.matchAll(/\S+/g)].map((match) => {
    const [start, end] = [match.index, match.index + match[0].length]
    const layout = edgesOf(node, start, end)[0] ?? run
    return { start, end, from: layout[low], to: layout[high] }
  })
  const pixels = context.getImageData(x, y, width, height)
  const stretches = splitWords(inkProfile(pixels, vertical), words.length)
  if (!stretches) return
  if (angle >= 180) stretches.reverse() // read from right to left or from bottom to top
  const origin = vertical ? page.top + y / scale : page.left + x / scale
  const painted = stretches.map(([start, end]) => ({
    from: origin + start / scale - PADDING * size,
    to: origin + end / scale + PADDING * size,
  }))
  // One gap taken for a space by mistake shifts the words after it as well.
  const isOtherWord = words.some(({ from, to }, index) => {
    const change = painted[index].to - painted[index].from - (to - from)
    return Math.abs(change) > MAX_WIDTH_CHANGE.share * (to - from) + MAX_WIDTH_CHANGE.size * size
  })
  if (isOtherWord) return

  /** Moves a position in the word that holds character `at` along with that word. */
  const shift = (position: number, at: number): number => {
    const index = words.findIndex((word) => word.start <= at && at < word.end)
    if (index < 0) return position
    const [layout, ink] = [words[index], painted[index]]
    const moved = Math.max(Math.abs(ink.from - layout.from), Math.abs(ink.to - layout.to))
    if (moved > MAX_SHIFT * size) return position
    const ratio = (position - layout.from) / (layout.to - layout.from)
    return ink.from + ratio * (ink.to - ink.from)
  }
  const [first, last] = angle >= 180 ? [high, low] : [low, high]
  if (from > 0) box[first] = shift(box[first], from)
  if (to < node.length) box[last] = shift(box[last], to - 1)
}
