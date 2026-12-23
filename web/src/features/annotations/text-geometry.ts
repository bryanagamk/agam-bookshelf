import type { PageOverlayContext } from '@/features/reader'
import type { Edges, Rect } from './engine/rects'

/** A piece of text on the page: fractions of the page box, and clockwise quarter turns. */
interface Piece extends Edges {
  turn: number
}

/** Scanned text is often a little askew; what is turned further, like a watermark, is no line. */
const MAX_SKEW = 15
const isAskew = (angle: number) => Math.abs(angle - Math.round(angle / 90) * 90) > MAX_SKEW

const quarterTurns = (angle: number) => ((Math.round(angle / 90) % 4) + 4) % 4
/** The places are fractions, so they stay right when the page is zoomed. */
const measured = new WeakMap<HTMLElement, Piece[]>()

function piecesOf({ viewport, textLayer, textLayerStatus }: PageOverlayContext): Piece[] {
  if (textLayerStatus !== 'ready' || !textLayer) return []
  const known = measured.get(textLayer)
  if (known) return known
  const box = textLayer.getBoundingClientRect()
  if (box.width === 0 || box.height === 0) return []
  const spans = textLayer.querySelectorAll<HTMLElement>('span:not(.markedContent)')
  const pieces = [...spans].flatMap((span) => {
    const { left, top, right, bottom } = span.getBoundingClientRect()
    // pdf.js writes no `--rotate` for level text.
    const angle = viewport.rotation + (parseFloat(span.style.getPropertyValue('--rotate')) || 0)
    if (left === right || top === bottom || !span.textContent?.trim() || isAskew(angle)) return []
    return {
      left: (left - box.left) / box.width,
      top: (top - box.top) / box.height,
      right: (right - box.left) / box.width,
      bottom: (bottom - box.top) / box.height,
      turn: quarterTurns(angle),
    }
  })
  measured.set(textLayer, pieces)
  return pieces
}

/**
 * Clockwise quarter turns of the text under a rect: a label may differ from the rest of the page.
 * The pieces vote, each by how well it fits: a large watermark lies under everything, but its box is
 * neither as small as the rect nor its line as thin.
 */
export function turnAt(context: PageOverlayContext, [x, y, w, h]: Rect): number {
  const votes = [0, 0, 0, 0]
  for (const { left, top, right, bottom, turn } of piecesOf(context)) {
    const width = Math.min(x + w, right) - Math.max(x, left)
    const height = Math.min(y + h, bottom) - Math.max(y, top)
    if (width <= 0 || height <= 0) continue
    const common = width * height
    const all = w * h + (right - left) * (bottom - top) - common
    const [line, own] = turn % 2 ? [right - left, w] : [bottom - top, h]
    votes[turn] += (common / all) * (Math.min(line, own) / Math.max(line, own))
  }
  const most = Math.max(...votes)
  return most > 0 ? votes.indexOf(most) : quarterTurns(context.viewport.rotation)
}

export interface MarginMark {
  /** In CSS px of the page. */
  left: number
  top: number
  width: number
  height: number
  /** Too little room for a symbol. */
  narrow: boolean
}

const EDGE = 2

/** Room for a mark in the margin where the line of `rect` starts, without covering letters. */
export function marginMark(context: PageOverlayContext, rect: Rect): MarginMark {
  const turn = turnAt(context, rect)
  const vertical = turn % 2 === 1 // the line runs up or down: its margin is above or below
  const atEnd = turn >= 2
  const [length, breadth] = vertical
    ? [context.height, context.width]
    : [context.width, context.height]
  const [x, y, w, h] = rect
  const from = (vertical ? x : y) * breadth
  const thickness = (vertical ? w : h) * breadth
  const middle = from + thickness / 2

  const reach = Math.max(thickness / 2, 10)
  let room = Infinity
  for (const piece of piecesOf(context)) {
    const [a, b] = vertical ? [piece.left, piece.right] : [piece.top, piece.bottom]
    if (b * breadth <= middle - reach || a * breadth >= middle + reach) continue
    const start = vertical ? piece.top : piece.left
    const end = vertical ? piece.bottom : piece.right
    room = Math.min(room, (atEnd ? 1 - end : start) * length)
  }
  const size = room >= 20 + 2 * EDGE ? 20 : 18
  const narrow = room < size + 2 * EDGE
  const edge = narrow ? 0 : EDGE
  const depth = narrow ? Math.min(3, Math.max(2, room - 1)) : size
  const along = atEnd ? length - edge - depth : edge
  const [across, extent] = narrow ? [from, thickness] : [middle - size / 2, size]
  return vertical
    ? { left: across, top: along, width: extent, height: depth, narrow }
    : { left: along, top: across, width: depth, height: extent, narrow }
}
