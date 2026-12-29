import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactElement,
} from 'react'
import { loadLater, showLoadFailure } from '@/components/load-later'
import { MenuPlaceholder, type MenuLook } from '@/components/menu-placeholder'
import { StandIn, StandInTrigger, type ElementProps } from '@/components/stand-in'

interface TriggerProps {
  /** Tombol atau tautan pembukanya, untuk `<…Trigger asChild>`. */
  children: ReactElement
  defaultOpen?: boolean
  /** Mengganti `align` bawaan menunya. */
  align?: MenuLook['align']
}

/** Jarak terjauh antara jari diangkat dan `click`-nya. */
const CLICK_MS = 400

/**
 * Menu yang kodenya baru dimuat setelah halaman tampil. Tombolnya ada sejak awal dan tidak pernah
 * diganti; menekannya lebih awal membuka menunya begitu selesai dimuat.
 */
export const deferMenu = <P extends TriggerProps>(
  load: () => Promise<ComponentType<P>>,
  look: MenuLook,
) => defer(load, look)

/** Sama, untuk tooltip: pembukanya sudah berfungsi sendiri. */
export const deferTooltip = <P extends TriggerProps>(load: () => Promise<ComponentType<P>>) =>
  defer(load)

function defer<P extends TriggerProps>(load: () => Promise<ComponentType<P>>, look?: MenuLook) {
  const { loadOnce, useLoaded } = loadLater(load)

  return function Deferred(props: P) {
    const [Loaded, setLoaded] = useLoaded()
    const [pressed, setPressed] = useState(false)
    // Radix membuka saat ditekan. Bila dipasang di tengah tekanan, ia hanya melihat `click`-nya dan
    // tidak membuka apa pun, jadi pemasangan menunggu dilepas.
    const [held, setHeld] = useState(false)
    const release = useRef<ReturnType<typeof setTimeout>>(undefined)
    const element = useRef<HTMLElement>(null)
    const adoptRef = useRef<(props: ElementProps) => void>(null)
    /** Seperti `pressed`, untuk yang selesai belakangan. */
    const wanted = useRef(false)
    const cancel = useCallback(() => {
      wanted.current = false
      setPressed(false)
    }, [])
    const adopt = useCallback((given: ElementProps) => adoptRef.current?.(given), [])

    useEffect(
      () => () => {
        wanted.current = false
        clearTimeout(release.current)
      },
      [],
    )

    useEffect(() => {
      if (!held) return
      const letGo = () => {
        clearTimeout(release.current)
        release.current = setTimeout(() => setHeld(false), CLICK_MS)
      }
      const events = ['pointerup', 'pointercancel', 'keyup', 'blur'] as const
      events.forEach((name) => window.addEventListener(name, letGo))
      return () => events.forEach((name) => window.removeEventListener(name, letGo))
    }, [held])

    function hold() {
      // Sisa tekanan sebelumnya, juga yang meleset dari tombolnya, jangan mengakhiri tekanan ini.
      clearTimeout(release.current)
      setHeld(true)
    }
    function press() {
      wanted.current = true
      setPressed(true)
      loadOnce().then(setLoaded, () => {
        // Sudah dibatalkan: tidak ada lagi yang menunggu menunya.
        if (!wanted.current) return
        cancel()
        showLoadFailure('Menu gagal dimuat')
      })
    }
    const menuProps: ElementProps = {
      'aria-haspopup': 'menu',
      'aria-expanded': pressed,
      onClick: () => {
        if (pressed) cancel()
        else press()
        setHeld(false)
      },
    }
    const early: ElementProps = {
      ...(look && menuProps),
      // Sebentar lagi mungkin ditekan.
      onPointerEnter: () => void loadOnce().catch(() => {}),
      onPointerDown: hold,
      onKeyDown: (event: KeyboardEvent) => {
        // Enter yang ditahan menjadi banyak klik, yang bergantian membuka dan membatalkan.
        if (look && event.key === 'Enter' && event.repeat) event.preventDefault()
        if (event.key === 'Enter' || event.key === ' ') hold()
        if (look && event.key === 'ArrowDown') {
          event.preventDefault()
          if (!event.repeat) press()
        }
      },
      // Pengguna sudah beralih ke hal lain: jangan tiba-tiba membuka menu.
      onBlur: cancel,
    }
    return (
      <>
        <StandInTrigger ref={element} adoptRef={adoptRef} early={early}>
          {props.children}
        </StandInTrigger>
        {look && pressed && !Loaded && (
          <MenuPlaceholder
            trigger={element}
            className={look.className}
            align={props.align ?? look.align}
            onCancel={cancel}
          />
        )}
        {Loaded && !held && (
          <Loaded {...props} defaultOpen={pressed}>
            <StandIn element={element} onProps={adopt} />
          </Loaded>
        )}
      </>
    )
  }
}
