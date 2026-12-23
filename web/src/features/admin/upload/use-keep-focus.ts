import { useLayoutEffect, useRef, type FocusEvent } from 'react'

/**
 * Untuk wadah yang tombolnya datang dan pergi: bila tombol yang sedang difokus hilang, fokus pindah
 * ke wadahnya, bukan ke `<body>`. Sebarkan hasilnya ke elemen wadah.
 */
export function useKeepFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const focused = useRef(false)
  useLayoutEffect(() => {
    if (focused.current && document.activeElement === document.body)
      ref.current?.focus({ preventScroll: true })
  })
  return {
    ref,
    tabIndex: -1,
    onFocus: () => {
      focused.current = true
    },
    // Tidak dipanggil React untuk elemen yang hilang karena digambar ulang.
    onBlur: ({ currentTarget, relatedTarget }: FocusEvent<T>) => {
      focused.current = currentTarget.contains(relatedTarget)
    },
  }
}
