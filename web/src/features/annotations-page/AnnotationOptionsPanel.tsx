import type { RefObject } from 'react'
import { Choices, OptionsSurface } from '@/components/OptionsSurface'
import {
  HIGHLIGHT_COLORS,
  type HighlightColor,
} from '@/features/annotations/engine/color'
import { BookPicker } from './BookPicker'
import { TYPES, type AnnotationParams, type AnnotationType } from './params'

export interface AnnotationOptionsProps {
  params: AnnotationParams
  onChange: (change: Partial<AnnotationParams>) => void
}

const ALL = 'all'
const TYPE_CHOICES = [{ value: ALL, label: 'Semua' }, ...TYPES] as {
  value: AnnotationType | typeof ALL
  label: string
}[]
const COLOR_CHOICES = [
  { value: ALL, label: 'Semua' },
  ...HIGHLIGHT_COLORS.map(({ id, label }) => ({
    value: id,
    label: (
      <>
        <ColorDot color={id} />
        {label}
      </>
    ),
  })),
] as { value: HighlightColor | typeof ALL; label: string }[]

function ColorDot({ color }: { color: HighlightColor }) {
  return (
    <span
      aria-hidden
      className="size-3.5 rounded-full"
      style={{ backgroundColor: `var(--highlight-${color})` }}
    />
  )
}

export default function AnnotationOptionsPanel({
  params,
  onChange,
  ...surface
}: AnnotationOptionsProps & {
  title: string
  open: boolean
  onClose: () => void
  trigger: RefObject<HTMLButtonElement | null>
}) {
  return (
    <OptionsSurface {...surface}>
      <div className="grid grid-cols-1 gap-6">
        <Choices
          label="Jenis"
          options={TYPE_CHOICES}
          value={params.type ?? ALL}
          onChange={(type) => onChange({ type: type === ALL ? undefined : type })}
        />
        <Choices
          label="Warna highlight"
          options={COLOR_CHOICES}
          value={params.color ?? ALL}
          onChange={(color) => onChange({ color: color === ALL ? undefined : color })}
        />
        <div>
          <h3 className="mb-2.5 text-sm font-semibold">Buku</h3>
          <BookPicker selected={params.book} onSelect={(book) => onChange({ book })} />
        </div>
      </div>
    </OptionsSurface>
  )
}
