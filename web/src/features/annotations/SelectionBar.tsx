import { Highlighter } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { HighlightColor } from './engine/color'
import { MAX_SELECTED_PAGES } from '@/features/reader'
import type { SelectionResult } from './engine/selection'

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
}

/** Shown while text is selected: one button that highlights it, or why that is not possible. */
export function SelectionBar({ selection, color, onHighlight }: SelectionBarProps) {
  return (
    <ReaderBar label="Teks terpilih">
      {selection.status === 'ready' ? (
        <Button variant="ghost" className="rounded-full px-5" onClick={onHighlight}>
          <Highlighter aria-hidden="true" />
          Tandai
          <span
            aria-hidden="true"
            className="size-4 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)]"
            style={{ backgroundColor: `var(--highlight-${color})` }}
          />
        </Button>
      ) : (
        <p role="status" className="px-4 py-2.5">
          {PROBLEM[selection.status]}
        </p>
      )}
    </ReaderBar>
  )
}

/** At the bottom of the screen: the menus of iOS and Android appear next to the selection. */
export function ReaderBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-20 flex justify-center px-2">
      <div
        role="toolbar"
        aria-label={label}
        className="agam-float pointer-events-auto flex max-w-full animate-in items-center rounded-[1.75rem] px-1.5 py-1 select-none fade-in-0 slide-in-from-bottom-3"
        // Pressing a button with the mouse must not drop the selection.
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
      >
        {children}
      </div>
    </div>
  )
}
