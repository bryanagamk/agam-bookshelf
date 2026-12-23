/** Stretches of consecutive columns with something painted on them, as `[from, to)`. */
export type Stretch = [from: number, to: number]

/** A colour channel further than this from the background is ink. */
const INK_CONTRAST = 40

/** What is painted in each column (or row, for vertical text) of a line, given its RGBA pixels. */
export function inkProfile(
  { data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>,
  vertical: boolean,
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
  const profile = new Array<boolean>(vertical ? height : width).fill(false)
  for (let i = 0; i < data.length; i += 4) {
    if (
      Math.abs(data[i] - data[paper]) > INK_CONTRAST ||
      Math.abs(data[i + 1] - data[paper + 1]) > INK_CONTRAST ||
      Math.abs(data[i + 2] - data[paper + 2]) > INK_CONTRAST
    ) {
      const pixel = i / 4
      profile[vertical ? Math.floor(pixel / width) : pixel % width] = true
    }
  }
  return profile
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
