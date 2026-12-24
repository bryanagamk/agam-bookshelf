/** Stretches of consecutive columns with something painted on them, as `[from, to)`. */
export type Stretch = [from: number, to: number]

/** A colour channel further than this from the background is ink. */
const INK_CONTRAST = 40

interface InkOptions {
  /** The letters stand with their tops towards the bottom or the right of the image. */
  flipped?: boolean
  /**
   * Looks only at the middle of the line. Misses quotation marks and the ends of some letters, but
   * also the tails of the line above where they touch letters of this one.
   */
  middleOnly?: boolean
}

/** What is painted in each column (or row, for vertical text) of a line, given its RGBA pixels. */
export function inkProfile(
  { data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>,
  vertical: boolean,
  { flipped = false, middleOnly = false }: InkOptions = {},
): boolean[] {
  // The most common colour is the paper, also on a tinted box or a dark page.
  const counts = new Map<number, number>()
  let paper = 0
  let most = 0
  for (let i = 0; i < data.length; i += 4) {
    const colour = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)
    const count = (counts.get(colour) ?? 0) + 1
    counts.set(colour, count)
    if (count > most) {
      most = count
      paper = i
    }
  }
  const ink = new Uint8Array(width * height)
  for (let i = 0; i < data.length; i += 4) {
    if (
      Math.abs(data[i] - data[paper]) > INK_CONTRAST ||
      Math.abs(data[i + 1] - data[paper + 1]) > INK_CONTRAST ||
      Math.abs(data[i + 2] - data[paper + 2]) > INK_CONTRAST
    ) {
      ink[i / 4] = 1
    }
  }
  const thickness = vertical ? width : height
  const isMiddle = (pixel: number) => {
    const at = ((vertical ? pixel % width : Math.floor(pixel / width)) + 0.5) / thickness
    const depth = flipped ? 1 - at : at
    return depth > MIDDLE[0] && depth < MIDDLE[1]
  }
  if (!middleOnly) eraseNeighbours(ink, width, height, vertical, isMiddle)
  const profile = new Array<boolean>(vertical ? height : width).fill(false)
  ink.forEach((painted, pixel) => {
    if (painted && (!middleOnly || isMiddle(pixel)))
      profile[vertical ? Math.floor(pixel / width) : pixel % width] = true
  })
  return profile
}

/** The part of a line that every letter reaches into, from the tops of the letters down. */
const MIDDLE = [0.35, 0.9]

/**
 * Where lines are set tight, the tails and tips of the lines above and below reach into this one.
 * Erases every shape that is cut off by the edge and does not reach the middle of the line.
 */
function eraseNeighbours(
  ink: Uint8Array,
  width: number,
  height: number,
  vertical: boolean,
  isMiddle: (pixel: number) => boolean,
): void {
  const seen = new Uint8Array(ink.length)
  const eraseShapeAt = (start: number) => {
    if (!ink[start] || seen[start]) return
    seen[start] = 1
    const shape = [start]
    let own = false
    for (const pixel of shape) {
      own ||= isMiddle(pixel)
      const column = pixel % width
      for (let next = Math.max(0, column - 1); next <= Math.min(width - 1, column + 1); next++) {
        for (let row = -1; row <= 1; row++) {
          const neighbour = pixel - column + next + row * width
          if (!ink[neighbour] || seen[neighbour]) continue // also outside of the image
          seen[neighbour] = 1
          shape.push(neighbour)
        }
      }
    }
    if (!own) for (const pixel of shape) ink[pixel] = 0
  }
  for (let i = 0; i < (vertical ? height : width); i++) {
    eraseShapeAt(vertical ? i * width : i)
    eraseShapeAt(vertical ? i * width + width - 1 : (height - 1) * width + i)
  }
}

/**
 * Where each of `count` words was painted: the widest blanks of a line are the spaces between its
 * words. Null when the line does not have that many blanks, for instance because it is underlined.
 */
export function splitWords(profile: readonly boolean[], count: number): Stretch[] | null {
  const first = profile.indexOf(true)
  const end = profile.lastIndexOf(true) + 1
  if (first < 0 || count < 1) return null
  const blanks: Stretch[] = []
  let from = first
  for (let i = first + 1; i < end; i++) {
    if (profile[i] && !profile[i - 1]) blanks.push([from, i])
    if (!profile[i] && profile[i - 1]) from = i
  }
  if (blanks.length < count - 1) return null
  const spaces = blanks
    .sort((a, b) => b[1] - b[0] - (a[1] - a[0]))
    .slice(0, count - 1)
    .sort((a, b) => a[0] - b[0])
  const starts = [first, ...spaces.map((space) => space[1])]
  const ends = [...spaces.map((space) => space[0]), end]
  return starts.map((start, index) => [start, ends[index]])
}

/**
 * Another font makes a word wider or narrower by a share of its width, plus a bit for its first and
 * last letter (in line heights).
 */
const MAX_WIDTH_CHANGE = { share: 0.12, size: 0.3 }

/**
 * Whether the painted stretches are the words of the text layer. A gap taken for a space by mistake
 * cuts one word short and glues two others together, so at least two words get another width. A
 * single one is only a word that another font draws differently, such as "…" or "—".
 */
export function isSameLine(
  words: readonly number[],
  painted: readonly number[],
  size: number,
): boolean {
  const different = words.filter((width, index) => {
    const allowed = MAX_WIDTH_CHANGE.share * width + MAX_WIDTH_CHANGE.size * size
    return Math.abs(painted[index] - width) > allowed
  })
  return different.length < 2
}
