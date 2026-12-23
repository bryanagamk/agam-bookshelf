import { useState } from 'react'
import { BottomSheet } from '@/components/BottomSheet'
import { TextField } from '@/components/TextField'
import { Button } from '@/components/ui/button'
import { useKeyboardInset } from './useKeyboardInset'

interface BookmarkSheetProps {
  /** The page whose bookmark gets a label; null when closed. */
  page: number | null
  label: string
  onSave: (label: string) => void
  onClose: () => void
}

export function BookmarkSheet({ page, label, onSave, onClose }: BookmarkSheetProps) {
  useKeyboardInset(page !== null)
  return (
    <BottomSheet
      open={page !== null}
      onClose={onClose}
      title={`Bookmark halaman ${page}`}
      overlay="clear"
      className="bottom-(--keyboard-inset,0px)"
    >
      <LabelForm key={page} label={label} onSave={onSave} />
    </BottomSheet>
  )
}

function LabelForm({ label, onSave }: Pick<BookmarkSheetProps, 'label' | 'onSave'>) {
  const [text, setText] = useState(label)
  return (
    <form
      className="grid gap-4 px-5 pb-5"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(text.trim())
      }}
    >
      <TextField
        data-autofocus
        label="Label"
        hint="Boleh kosong. Bookmark hanya terlihat oleh Anda."
        maxLength={200}
        autoComplete="off"
        enterKeyHint="done"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <Button type="submit" className="rounded-full">
        Simpan
      </Button>
    </form>
  )
}
