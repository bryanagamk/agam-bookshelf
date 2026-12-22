import { Monitor, Moon, Sun } from 'lucide-react'
import { useId } from 'react'
import { setThemePreference, useThemePreference, type ThemePreference } from './theme'

const OPTIONS: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Terang', icon: Sun },
  { value: 'dark', label: 'Gelap', icon: Moon },
  { value: 'system', label: 'Ikuti sistem', icon: Monitor },
]

export function ThemeSwitch() {
  const preference = useThemePreference()
  const name = useId()
  return (
    <fieldset className="flex w-fit rounded-lg border border-line">
      <legend className="sr-only">Tema tampilan</legend>
      {OPTIONS.map(({ value, label, icon: Icon }) => (
        <label
          key={value}
          title={label}
          className="relative flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-ink has-checked:bg-accent-soft has-checked:text-accent has-focus-visible:outline-2 has-focus-visible:outline-accent"
        >
          <input
            type="radio"
            name={name}
            value={value}
            checked={preference === value}
            onChange={() => setThemePreference(value)}
            className="absolute inset-0 cursor-pointer appearance-none outline-none"
          />
          <Icon aria-hidden className="pointer-events-none size-5" />
          <span className="sr-only">{label}</span>
        </label>
      ))}
    </fieldset>
  )
}
