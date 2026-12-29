import { useEffect, useEffectEvent, useState, type ComponentType } from 'react'
import { loadLater, showLoadFailure } from '@/components/load-later'

type DialogProps = { open: boolean } & (
  | { onClose: () => void }
  | { onOpenChange: (open: boolean) => void }
)

/**
 * Dialog, sheet, atau panel yang kodenya baru dimuat setelah halaman tampil. Pasang sejak awal dengan
 * `open={false}`; isinya baru dipasang saat pertama dibuka. Bila gagal dimuat, dialognya ditutup lagi
 * dengan pesan: halaman dan fokusnya tetap, dan membukanya lagi mencoba lagi.
 */
export function deferDialog<P extends DialogProps>(
  load: () => Promise<{ default: ComponentType<P> }>,
) {
  const { loadOnce, useLoaded } = loadLater(load)

  return function DeferredDialog(props: P) {
    const { open } = props
    const [loaded, setLoaded] = useLoaded()
    const [wasOpened, setWasOpened] = useState(open)
    if (open && !wasOpened) setWasOpened(true)

    const isWaiting = open && !loaded
    const onLoaded = useEffectEvent(setLoaded)
    const onFailed = useEffectEvent(() => {
      if ('onClose' in props) props.onClose()
      else props.onOpenChange(false)
      showLoadFailure('Bagian ini gagal dimuat')
    })
    useEffect(() => {
      if (!isWaiting) return
      let isCurrent = true
      loadOnce().then(
        (module) => isCurrent && onLoaded(module),
        // Sudah ditutup: tidak ada lagi yang menunggunya.
        () => isCurrent && onFailed(),
      )
      return () => {
        isCurrent = false
      }
    }, [isWaiting])

    if (!loaded || !wasOpened) return null
    const Dialog = loaded.default
    return <Dialog {...props} />
  }
}
