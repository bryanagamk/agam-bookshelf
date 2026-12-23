import { Slot } from 'radix-ui'
import {
  useImperativeHandle,
  useLayoutEffect,
  useState,
  type HTMLAttributes,
  type ReactElement,
  type Ref,
} from 'react'

/**
 * Sepasang komponen untuk deferred.tsx. Elemennya sudah ada di halaman sebelum menunya dimuat, dan
 * mengganti elemen berarti kehilangan fokus, posisi pembaca layar, atau tekanan yang sedang terjadi.
 */
export type ElementProps = HTMLAttributes<HTMLElement>

/** Elemen yang sebenarnya. Setelah ada `<StandIn>`, perilakunya mengikuti `<…Trigger>` Radix. */
export function StandInTrigger({
  ref,
  adoptRef,
  early,
  children,
}: {
  ref: Ref<HTMLElement>
  adoptRef: Ref<(props: ElementProps) => void>
  early: ElementProps
  children: ReactElement
}) {
  // Disimpan di sini, bukan di induknya, supaya perubahannya tidak me-render menunya lagi.
  const [adopted, setAdopted] = useState<ElementProps>()
  useImperativeHandle(adoptRef, () => setAdopted, [])
  return (
    <Slot.Root ref={ref} {...(adopted ?? early)}>
      {children}
    </Slot.Root>
  )
}

/** Anak `<…Trigger asChild>`: meneruskan prop dan ref-nya ke elemen di atas. */
export function StandIn({
  ref,
  element,
  onProps,
  ...given
}: {
  ref?: Ref<HTMLElement>
  element: { current: HTMLElement | null }
  onProps: (props: ElementProps) => void
} & ElementProps) {
  useImperativeHandle(ref, () => element.current!, [element])
  useLayoutEffect(() => onProps(given))
  return null
}
