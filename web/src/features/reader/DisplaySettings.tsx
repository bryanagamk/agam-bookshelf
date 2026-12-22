import { useId } from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import type { Zoom } from './layout'
import { THEME_CHOICES, type ReaderThemeChoice } from './preferences'

const THEMES: Record<ReaderThemeChoice, { label: string; swatch: string }> = {
  auto: {
    label: 'Otomatis',
    swatch: 'bg-[linear-gradient(115deg,#fff_50%,#1a1a1a_50.5%)] text-neutral-900',
  },
  light: { label: 'Terang', swatch: 'bg-white text-neutral-900' },
  sepia: { label: 'Sepia', swatch: 'bg-[#f6ecd6] text-[#3b2f1e]' },
  dark: { label: 'Gelap', swatch: 'bg-[#1a1a1a] text-neutral-100' },
}

const FITS: { value: string; label: string; zoom: Zoom }[] = [
  { value: 'fit-width', label: 'Pas lebar', zoom: 'fit-width' },
  { value: 'fit-page', label: 'Pas halaman', zoom: 'fit-page' },
  { value: '1', label: '100%', zoom: 1 },
]

export interface DisplaySettingsProps {
  theme: ReaderThemeChoice
  zoom: Zoom
  onThemeChange: (theme: ReaderThemeChoice) => void
  onZoomChange: (zoom: Zoom) => void
  /** Phones: zooming is a gesture there, so mention it and leave out the fixed size. */
  touch: boolean
}

export function DisplaySettings(props: DisplaySettingsProps) {
  const id = useId()
  return (
    <div className="grid gap-5">
      <div className="grid gap-2.5">
        <h3 id={`${id}-theme`} className="text-xs font-semibold text-muted-foreground">
          Tema halaman
        </h3>
        <ToggleGroup
          type="single"
          spacing={2}
          aria-labelledby={`${id}-theme`}
          className="grid w-full grid-cols-4"
          value={props.theme}
          // Radix sends '' when the active choice is pressed again: keep it.
          onValueChange={(theme) => theme && props.onThemeChange(theme as ReaderThemeChoice)}
        >
          {THEME_CHOICES.map((theme) => (
            <ToggleGroupItem
              key={theme}
              value={theme}
              className="group h-auto flex-col gap-1.5 p-0 hover:bg-transparent data-[state=on]:bg-transparent dense:h-auto"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'agam-swatch grid h-16 w-full place-items-center rounded-xl text-xl font-semibold group-data-[state=on]:ring-2 group-data-[state=on]:ring-primary group-data-[state=on]:ring-offset-2 group-data-[state=on]:ring-offset-popover',
                  THEMES[theme].swatch,
                )}
              >
                {theme === 'auto' ? (
                  <span>
                    A<span className="text-neutral-100">a</span>
                  </span>
                ) : (
                  'Aa'
                )}
              </span>
              <span className="text-xs text-muted-foreground group-data-[state=on]:font-semibold group-data-[state=on]:text-foreground">
                {THEMES[theme].label}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div className="grid gap-2.5">
        <h3 id={`${id}-fit`} className="text-xs font-semibold text-muted-foreground">
          Ukuran halaman
        </h3>
        <ToggleGroup
          type="single"
          spacing={1}
          aria-labelledby={`${id}-fit`}
          className="grid w-full auto-cols-fr grid-flow-col rounded-xl bg-secondary p-1"
          value={String(props.zoom)}
          onValueChange={(value) => {
            const fit = FITS.find((option) => option.value === value)
            if (fit) props.onZoomChange(fit.zoom)
          }}
        >
          {FITS.filter((fit) => !props.touch || fit.zoom !== 1).map(({ value, label }) => (
            <ToggleGroupItem
              key={value}
              value={value}
              className="px-1 text-muted-foreground data-[state=on]:bg-segment data-[state=on]:text-foreground data-[state=on]:shadow-sm"
            >
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {props.touch && (
          <p className="text-xs text-muted-foreground">
            Cubit halaman untuk memperbesar, ketuk dua kali untuk kembali.
          </p>
        )}
      </div>
    </div>
  )
}
