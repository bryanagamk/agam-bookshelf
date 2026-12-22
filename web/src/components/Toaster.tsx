import { lazy, Suspense, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { useAssertiveMessage } from './toast-announcer'

const Sonner = lazy(async (): Promise<{ default: ComponentType }> => {
  try {
    return { default: (await import('@/components/ui/sonner')).Toaster }
  } catch {
    // Gagal diunduh (offline): aplikasi tetap jalan, error tetap dibacakan region di bawah.
    return { default: () => null }
  }
})

/**
 * Pasang sekali di App; hasilnya di luar #root. Kedua live region sudah ada sebelum pesannya:
 * sonner menyediakan yang sopan (`polite`), dan error dibacakan lewat region `alert` di sini.
 */
export function Toaster() {
  const alert = useAssertiveMessage()
  return createPortal(
    <>
      <Suspense>
        <Sonner />
      </Suspense>
      <div role="alert" aria-live="assertive" className="sr-only">
        {alert}
      </div>
    </>,
    document.body,
  )
}
