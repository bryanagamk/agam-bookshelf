import { Copy, Highlighter, NotebookPen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MAX_SELECTED_PAGES } from '@/features/reader'
import type { HighlightColor } from './engine/color'
import type { SelectionResult } from './engine/selection'
import { BarButton, ReaderBar } from './ReaderBar'

const PROBLEM = {
  'too-many-pages': `Terlalu panjang. Pilih paling banyak ${MAX_SELECTED_PAGES} halaman.`,
  'too-long': 'Terlalu panjang untuk satu highlight. Pilih lebih sedikit teks.',
  loading: 'Memuat halaman yang dipilih…',
}

interface SelectionBarProps {
  selection: SelectionResult
  /** Colour the new highlight gets: the one used last. */
  color: HighlightColor
  onHighlight: () => void
  /** Highlights the text as well: a note needs something to belong to. */
  onNote?: () => void
  onCopy?: () => void
  onFocusLost?: () => void
}

/** Shown while text is selected: one button that highlights it, or why that is not possible. */
export function SelectionBar(props: SelectionBarProps) {
  const { selection, color, onHighlight, onNote, onCopy, onFocusLost } = props
  return (
    <ReaderBar label="Teks terpilih" onFocusLost={onFocusLost}>
      {selection.status === 'ready' ? (
        <>
          <Button variant="ghost" className="h-12 rounded-full px-5 dense:h-12" onClick={onHighlight}>
            <Highlighter aria-hidden="true" />
            Tandai
            <span
              aria-hidden="true"
              className="size-4 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)]"
              style={{ backgroundColor: `var(--highlight-${color})` }}
            />
          </Button>
          {onNote && (
            <BarButton icon={NotebookPen} onClick={onNote}>
              Catatan
            </BarButton>
          )}
          {onCopy && (
            <BarButton icon={Copy} onClick={onCopy}>
              Salin
            </BarButton>
          )}
        </>
      ) : (
        <p role="status" className="px-4 py-2.5">
          {PROBLEM[selection.status]}
        </p>
      )}
    </ReaderBar>
  )
}
