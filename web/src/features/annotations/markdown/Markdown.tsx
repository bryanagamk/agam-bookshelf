import type { ReactNode } from 'react'
import { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { parseMarkdown, type Inline } from './parse'

/** Renders a note. No HTML passes through: React escapes text, and `safeHref` checks every link. */
export function Markdown({ source, className }: { source: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source])
  return (
    <div className={cn('grid gap-2 leading-relaxed wrap-anywhere', className)}>
      {blocks.map((block, index) => {
        if (block.type === 'paragraph') return <p key={index}>{renderInline(block.children)}</p>
        const items = block.items.map((item, i) => <li key={i}>{renderInline(item)}</li>)
        return block.ordered ? (
          <ol key={index} start={block.start} className="list-decimal pl-6">
            {items}
          </ol>
        ) : (
          <ul key={index} className="list-disc pl-5">
            {items}
          </ul>
        )
      })}
    </div>
  )
}

function renderInline(parts: Inline[]): ReactNode[] {
  return parts.map((part, index) => {
    if (typeof part === 'string') return part
    if (part.type === 'break') return <br key={index} />
    const children = renderInline(part.children)
    if (part.type === 'strong') return <strong key={index}>{children}</strong>
    if (part.type === 'em') return <em key={index}>{children}</em>
    return (
      <a
        key={index}
        href={part.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        // The text can claim another address than the one it leads to.
        title={part.href}
        className="text-primary underline underline-offset-2"
      >
        {children}
      </a>
    )
  })
}
