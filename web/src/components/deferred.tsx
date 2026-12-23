import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Slot } from 'radix-ui'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactElement,
} from 'react'
import { toast } from '@/components/toast'

interface TriggerProps {
  /** Tombol atau tautan pembukanya. */
  children: ReactElement
  defaultOpen?: boolean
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
 * Menu yang kodenya baru dimuat setelah halaman tampil. Tombolnya langsung ada dengan rupa yang
 * sama; menekannya lebih awal membuka menunya begitu selesai dimuat.
 */
export const deferMenu = <P extends TriggerProps>(load: () => Promise<ComponentType<P>>) =>
  defer(load, true)

/** Sama, untuk tooltip: pembukanya sudah berfungsi sendiri. */
export const deferTooltip = <P extends TriggerProps>(load: () => Promise<ComponentType<P>>) =>
  defer(load, false)

function defer<P extends TriggerProps>(load: () => Promise<ComponentType<P>>, isMenu: boolean) {
  let ready: ComponentType<P> | undefined
  const loadOnce = async () => (ready ??= await load())
  /** Dipakai bersama oleh semua tombol sejenis, mis. satu per baris. */
  let background: Promise<void> | undefined

  return function Deferred(props: P) {
    const client = useQueryClient()
    const [Loaded, setLoaded] = useState(() => ready)
    const [pressed, setPressed] = useState(false)
    // Elemennya diganti saat selesai dimuat. Bila itu terjadi di tengah tekanan, browser tidak
    // mengirim `click`, jadi penggantian menunggu dilepas.
    const [held, setHeld] = useState(false)
    const release = useRef<ReturnType<typeof setTimeout>>(undefined)
    const focused = useRef(false)
    const keepFocus = useCallback((element: HTMLElement | null) => {
      if (focused.current) element?.focus({ preventScroll: true })
      focused.current = false
    }, [])

    useEffect(() => {
      let mounted = true
      background ??= untilQuiet(client)
      background.then(loadOnce).then(
        (component) => mounted && setLoaded(() => component),
        () => {}, // dicoba lagi saat ditekan
      )
      return () => {
        mounted = false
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

    if (Loaded && !held) {
      return (
        <Loaded {...props} defaultOpen={pressed}>
          <Slot.Root ref={keepFocus}>{props.children}</Slot.Root>
        </Loaded>
      )
    }

    function press() {
      setPressed(true)
      loadOnce().then(
        (component) => setLoaded(() => component),
        () => {
          setPressed(false)
          toast.error('Menu gagal dimuat. Periksa koneksi internet Anda, lalu coba lagi.')
        },
      )
    }
    const menuProps: HTMLAttributes<HTMLElement> = {
      'aria-haspopup': 'menu',
      'aria-expanded': pressed,
      onClick: () => {
        press()
        setHeld(false)
      },
    }
    return (
      <Slot.Root
        {...(isMenu && menuProps)}
        onPointerDown={() => setHeld(true)}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Enter' || event.key === ' ') setHeld(true)
          if (isMenu && event.key === 'ArrowDown') {
            event.preventDefault()
            press()
          }
        }}
        // Sebentar lagi mungkin ditekan.
        onPointerEnter={() => void loadOnce().catch(() => {})}
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false
          // Pengguna sudah beralih ke hal lain: jangan tiba-tiba membuka menu.
          setPressed(false)
        }}
      >
        {props.children}
      </Slot.Root>
    )
  }
}
