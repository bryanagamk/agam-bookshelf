import type { ReactElement } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { ReadingStatus } from './queries'

export function StatusMenu({
  labels,
  status,
  onChange,
  defaultOpen,
  children,
}: {
  labels: Record<ReadingStatus, string>
  status: ReadingStatus
  onChange: (status: ReadingStatus) => void
  defaultOpen?: boolean
  children: ReactElement
}) {
  return (
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuRadioGroup
          aria-label="Status baca"
          value={status}
          onValueChange={(next) => onChange(next as ReadingStatus)}
        >
          {Object.entries(labels).map(([value, label]) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
