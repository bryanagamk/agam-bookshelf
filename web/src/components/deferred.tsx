import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactElement,
} from 'react'
import { MenuPlaceholder, type MenuLook } from '@/components/menu-placeholder'
import { StandIn, StandInTrigger, type ElementProps } from '@/components/stand-in'
import { toast } from '@/components/toast'

interface TriggerProps {
  /** Tombol atau tautan pembukanya, untuk `<…Trigger asChild>`. */
  children: ReactElement
  defaultOpen?: boolean
  /** Mengganti `align` bawaan menunya. */
  align?: MenuLook['align']
}

/** Jarak terjauh antara jari diangkat dan `click`-nya. */
const CLICK_MS = 400
const QUIET_MS = 200

/** Isi halaman didahulukan: di jaringan lambat keduanya berebut koneksi. */
async function untilQuiet(client: QueryClient) {
  do await new Promise((resolve) => setTimeout(resolve, QUIET_MS))
  while (client.isFetching() > 0)
}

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
  let ready: ComponentType<P> | undefined
  const loadOnce = async () => (ready ??= await load())
  /** Dipakai bersama oleh semua tombol sejenis, mis. satu per baris. */
  let background: Promise<void> | undefined

  return function Deferred(props: P) {
    const client = useQueryClient()
    const [Loaded, setLoaded] = useState(() => ready)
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

    useEffect(() => {
      let mounted = true
      background ??= untilQuiet(client)
      background.then(loadOnce).then(
        (component) => mounted && setLoaded(() => component),
        () => {}, // dicoba lagi saat ditekan
      )
      return () => {
        mounted = false
        wanted.current = false
        clearTimeout(release.current)
      }
    }, [client])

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

    function press() {
      wanted.current = true
      setPressed(true)
      loadOnce().then(
        (component) => setLoaded(() => component),
        () => {
          // Sudah dibatalkan: tidak ada lagi yang menunggu menunya.
          if (!wanted.current) return
          cancel()
          toast.error(
            'Menu gagal dimuat. Periksa koneksi internet Anda lalu coba lagi, atau muat ulang halaman ini.',
          )
        },
      )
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
      onPointerDown: () => setHeld(true),
      onKeyDown: (event: KeyboardEvent) => {
        // Enter yang ditahan menjadi banyak klik, yang bergantian membuka dan membatalkan.
        if (look && event.key === 'Enter' && event.repeat) event.preventDefault()
        if (event.key === 'Enter' || event.key === ' ') setHeld(true)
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
