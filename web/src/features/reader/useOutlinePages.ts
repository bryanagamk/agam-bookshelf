import { useEffect, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { OutlineNode } from './OutlinePanel'
import { destinationPage } from './pdf/destination'

/** Page of each outline entry; entries that point nowhere are missing. */
export type OutlinePages = ReadonlyMap<OutlineNode, number>

const NONE: OutlinePages = new Map()

/** `enabled` keeps this until it is needed: finding pages can download parts of the file. */
export function useOutlinePages(
  doc: PDFDocumentProxy,
  outline: OutlineNode[],
  enabled: boolean,
): OutlinePages {
  const [pages, setPages] = useState(NONE)
  useEffect(() => {
    if (!enabled || outline.length === 0) return
    let active = true
    const resolve = async () => {
      const found = new Map<OutlineNode, number>()
      for (const node of flatten(outline)) {
        const page = await destinationPage(doc, node.dest)
        if (!active) return
        if (page) found.set(node, page)
      }
      setPages(found)
    }
    void resolve()
    return () => {
      active = false
    }
  }, [doc, outline, enabled])
  return pages
}

function flatten(nodes: OutlineNode[]): OutlineNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.items)])
}

/** The entry a page belongs to: the last one that starts at or before it. */
export function chapterAt(pages: OutlinePages, page: number): OutlineNode | null {
  let best: OutlineNode | null = null
  let bestPage = 0
  for (const [node, start] of pages) {
    if (start <= page && start >= bestPage) {
      best = node
      bestPage = start
    }
  }
  return best
}
