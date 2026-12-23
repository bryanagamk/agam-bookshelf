/**
 * The simple Markdown of notes: paragraphs, bold, italic, lists and links. Everything else,
 * HTML included, is text. The result is data and never becomes HTML by itself.
 */
export type Inline =
  | string
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'break' }

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'list'; ordered: boolean; start: number; items: Inline[][] }

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/** The address as the browser will use it, or null when it is not allowed as a link. */
export function safeHref(destination: string): string | null {
  // Only absolute addresses: a relative one would lead somewhere inside this app.
  if (!/^(https?:\/\/|mailto:)/i.test(destination) || !URL.canParse(destination)) return null
  const { protocol, href } = new URL(destination)
  return SAFE_PROTOCOLS.has(protocol) ? href : null
}

const LIST_ITEM = /^\s{0,12}(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = []
  /** Lines of the open paragraph or list item; null between blocks. */
  let lines: string[] | null = null
  let list: { ordered: boolean; start: number; items: string[][] } | null = null

  const closeParagraph = () => {
    if (lines && !list) blocks.push({ type: 'paragraph', children: parseLines(lines) })
    lines = null
  }
  const closeList = () => {
    if (list) blocks.push({ type: 'list', ...list, items: list.items.map(parseLines) })
    list = null
    lines = null
  }
  for (const line of source.split(/\r\n?|\n/)) {
    const item = LIST_ITEM.exec(line)
    if (line.trim() === '') {
      closeParagraph() // a list goes on after an empty line, if another item follows
    } else if (item) {
      const ordered = item[1] === undefined
      if (!list) closeParagraph()
      else if (list.ordered !== ordered) closeList()
      list ??= { ordered, start: ordered ? Number(item[2]) : 1, items: [] }
      lines = [item[3]]
      list.items.push(lines)
    } else if (lines) {
      ;(lines as string[]).push(line)
    } else {
      closeList()
      lines = [line]
    }
  }
  closeParagraph()
  closeList()
  return blocks
}

/** A new line in the note is a new line on screen, as in the field it was typed in. */
function parseLines(lines: string[]): Inline[] {
  return parseInline(lines.map((line) => line.trim()).join('\n'), true)
}

/** `[text](address "title")`. Neither part can hold a `[`, so a scan never starts over. */
const LINK =
  /\[((?:[^[\]\\\n]|\\.)*)\]\(\s*<?([^\s<>()]*(?:\([^\s<>()]*\)[^\s<>()]*)*)>?(?:\s+"[^"\n]*")?\s*\)/y
const ANGLE_LINK = /<((?:https?:\/\/|mailto:)[^\s<>]+)>/iy
const BARE_LINK = /https?:\/\/[^\s<>"]+/iy
const ESCAPE = /\\([\\`*_{}[\]()#+\-.!<>~|&])/y

type Marker = '**' | '__' | '*' | '_'
interface Open {
  marker: Marker
  children: Inline[]
}

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char)
const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char)

/**
 * One pass over the text. Each marker can be open once, so nesting ends at four levels and a note
 * full of loose asterisks takes no longer than any other.
 */
function parseInline(text: string, links: boolean): Inline[] {
  const root: Inline[] = []
  const open: Open[] = []
  const target = () => open.at(-1)?.children ?? root
  const add = (part: Inline) => {
    const children = target()
    const last = children.at(-1)
    if (typeof part === 'string' && typeof last === 'string') children[children.length - 1] = last + part
    else if (part !== '') children.push(part)
  }
  /** The marker had no end: it was text. */
  const giveUp = () => {
    const { marker, children } = open.pop()!
    add(marker)
    children.forEach(add)
  }
  const match = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at
    return pattern.exec(text)
  }

  let i = 0
  while (i < text.length) {
    const char = text[i]
    if (char === '\n') {
      add({ type: 'break' })
      i++
      continue
    }
    if (char === '\\') {
      const escaped = match(ESCAPE, i)
      add(escaped ? escaped[1] : char)
      i += escaped ? 2 : 1
      continue
    }
    if (links) {
      const link = readLink(text, i, match)
      if (link) {
        add(link.part)
        i += link.length
        continue
      }
    }
    if (char === '*' || char === '_') {
      const double = text[i + 1] === char
      const candidates = (double ? [char + char, char] : [char]) as Marker[]
      // Of `***` the innermost one ends first.
      const top = open.at(-1)?.marker
      if (top && candidates.includes(top)) candidates.sort((a) => (a === top ? -1 : 1))
      const marker = candidates.find((candidate) => {
        const before = text[i - 1]
        const after = text[i + candidate.length]
        const inWord = char === '_' && isWord(before) && isWord(after)
        if (inWord) return false
        return open.some((other) => other.marker === candidate) ? !isSpace(before) : !isSpace(after)
      })
      if (marker) {
        i += marker.length
        if (!open.some((other) => other.marker === marker)) {
          open.push({ marker, children: [] })
          continue
        }
        while (open.at(-1)!.marker !== marker) giveUp()
        const { children } = open.pop()!
        if (children.length > 0) add({ type: marker.length === 2 ? 'strong' : 'em', children })
        else add(marker + marker)
        continue
      }
      const run = double ? 2 : 1
      add(text.slice(i, i + run))
      i += run
      continue
    }
    add(char)
    i++
  }
  while (open.length > 0) giveUp()
  return root
}

function readLink(
  text: string,
  at: number,
  match: (pattern: RegExp, at: number) => RegExpExecArray | null,
): { part: Inline; length: number } | null {
  const char = text[at]
  if (char === '[') {
    const found = match(LINK, at)
    if (!found) return null
    const href = safeHref(found[2])
    // Shown as it was typed, so that nobody takes it for a link that works.
    if (!href) return { part: found[0], length: found[0].length }
    const children = parseInline(found[1], false)
    return {
      part: { type: 'link', href, children: children.length > 0 ? children : [found[2]] },
      length: found[0].length,
    }
  }
  if (char === '<') {
    const found = match(ANGLE_LINK, at)
    const href = found && safeHref(found[1])
    if (!found || !href) return null
    return { part: { type: 'link', href, children: [found[1]] }, length: found[0].length }
  }
  if ((char === 'h' || char === 'H') && !isWord(text[at - 1])) {
    const found = match(BARE_LINK, at)
    if (!found) return null
    const address = trimAddress(found[0])
    const href = safeHref(address)
    if (!href) return null
    return { part: { type: 'link', href, children: [address] }, length: address.length }
  }
  return null
}

/** Without the punctuation of the sentence around it. */
function trimAddress(address: string): string {
  let end = address.length
  let unmatched = 0
  for (const char of address) unmatched += char === ')' ? 1 : char === '(' ? -1 : 0
  for (; end > 0; end--) {
    const last = address[end - 1]
    if (last === ')' && unmatched > 0) unmatched--
    else if (!/[.,;:!?'*_\]]/.test(last)) break
  }
  return address.slice(0, end)
}

/** For lists of notes, where there is no room for formatting. */
export function plainText(source: string): string {
  const inline = (parts: Inline[]): string =>
    parts
      .map((part) =>
        typeof part === 'string' ? part : part.type === 'break' ? ' ' : inline(part.children),
      )
      .join('')
  return parseMarkdown(source)
    .map((block) =>
      block.type === 'paragraph' ? inline(block.children) : block.items.map(inline).join(' · '),
    )
    .join(' ')
}
