import { Slider } from '@/components/ui/slider'

interface PageScrubberProps {
  page: number
  pageCount: number
  /** The page under the thumb while dragging, null otherwise. */
  preview: number | null
  onPreview: (page: number | null) => void
  chapter: string | null
  onGoToPage: (page: number) => void
}

/** Jumps on release: every page passed on the way would otherwise be downloaded and drawn. */
export function PageScrubber(props: PageScrubberProps) {
  const { page, pageCount, preview, onPreview, chapter, onGoToPage } = props
  const shown = preview ?? page
  return (
    <Slider
      min={1}
      max={Math.max(pageCount, 2)}
      disabled={pageCount < 2}
      value={[shown]}
      onValueChange={([next]) => onPreview(next)}
      onValueCommit={([next]) => {
        onPreview(null)
        onGoToPage(next)
      }}
      onLostPointerCapture={() => onPreview(null)}
      thumb={{
        'aria-label': 'Halaman',
        'aria-valuetext': `Halaman ${shown} dari ${pageCount}${chapter ? `, ${chapter}` : ''}`,
      }}
    />
  )
}
