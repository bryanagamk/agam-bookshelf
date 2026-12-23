/** The text of one page and where each piece of it sits in the text layer. */
export interface PageText {
  page: number
  layer: HTMLElement
  /** Lines end with `\n`, everything else is as in the PDF. */
  text: string
  runs: TextRun[]
}

export interface TextRun {
  node: Text
  /** Index in `PageText.text` of the first character of `node`. */
  start: number
}

/** Characters `[start, end)` of a page's text. */
export interface CharRange {
  start: number
  end: number
}

export function readPageText(page: number, layer: HTMLElement): PageText {
  const runs: TextRun[] = []
  let text = ''
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) {
      runs.push({ node, start: text.length })
      text += node.data
    } else if (node.nodeName === 'BR') {
      text += '\n'
    }
  }
  return { page, layer, text, runs }
}

/** The part of a DOM range on this page, or null when it holds nothing but white space there. */
export function charRangeOf({ text, runs }: PageText, range: Range): CharRange | null {
  let start = -1
  let end = -1
  for (const { node, start: base } of runs) {
    if (!range.intersectsNode(node)) continue
    const from = node === range.startContainer ? range.startOffset : 0
    const to = node === range.endContainer ? range.endOffset : node.length
    if (from >= to) continue
    if (start < 0) start = base + from
    end = base + to
  }
  while (start < end && /\s/.test(text[start])) start++
  while (start < end && /\s/.test(text[end - 1])) end--
  return start < end ? { start, end } : null
}

/** Hyphens inside a word: "buku-buku" is one word, which `Intl.Segmenter` splits. */
const HYPHEN = /^[-\u00AD\u2010\u2011]$/

export function wordsOf(text: string): CharRange[] {
  if (typeof Intl.Segmenter !== 'function') {
    return [...text.matchAll(/[\p{L}\p{N}\p{M}]+(?:[-\u00AD\u2010\u2011'’.][\p{L}\p{N}\p{M}]+)*/gu)].map(
      (match) => ({ start: match.index, end: match.index + match[0].length }),
    )
  }
  const words: CharRange[] = []
  for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
    if (!part.isWordLike) continue
    const end = part.index + part.segment.length
    const last = words.at(-1)
    if (last && HYPHEN.test(text.slice(last.end, part.index))) last.end = end
    else words.push({ start: part.index, end })
  }
  return words
}

/** Grows a range to whole words. Punctuation at its ends stays the way it was selected. */
export function snapToWords(range: CharRange, words: readonly CharRange[]): CharRange {
  const first = words.find((word) => word.end > range.start)
  const last = words.findLast((word) => word.start < range.end)
  return {
    start: Math.min(range.start, first?.start ?? range.start),
    end: Math.max(range.end, last?.end ?? range.end),
  }
}

/** Plain text on one line: lines are joined with a space, control characters dropped. */
export function quoteOf({ text }: PageText, { start, end }: CharRange): string {
  return text
    .slice(start, end)
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cs}]/gu, '')
    .trim()
}
