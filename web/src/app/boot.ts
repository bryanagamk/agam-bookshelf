import { useLayoutEffect } from 'react'

/**
 * Layar pembuka di index.html, yang tampil sebelum aplikasi ini termuat. Bilahnya maju satu langkah
 * untuk setiap hal yang benar-benar selesai: 1 HTML, 2 CSS (public/boot.js), 3 JavaScript, 4 kode
 * halaman pertama, 5 akun. Layarnya dibuang begitu tidak ada `BootHold` yang terpasang.
 */
const screen = () => document.getElementById('boot')

/**
 * Yang tergambar di balik layar pembuka belum boleh difokus atau dibaca pembaca layar. Hanya selama
 * ada penahan, jadi tidak bisa tertinggal di halaman yang sudah jadi.
 */
function update(): void {
  const root = document.getElementById('root')
  if (root) root.inert = holds > 0 && screen() !== null
}

let holds = 0
let started = false

function advance(step: number): void {
  const bar = screen()?.querySelector('progress')
  if (bar) bar.value = Math.max(bar.value, step)
}

/** Dalam microtask: penahan yang berganti di satu render tidak membukanya, dan belum ada yang tergambar. */
function check(): void {
  queueMicrotask(() => {
    if (started && holds === 0) screen()?.remove()
  })
}

/** Dari `App`, setelah render pertamanya. */
export function useBootEnd(): void {
  useLayoutEffect(() => {
    started = true
    advance(3)
    check()
  }, [])
}

/** Pasang di tampilan yang hanya menunggu, sebelum halaman pertama punya isi. */
export function BootHold({ step }: { step: 4 | 5 }) {
  useLayoutEffect(() => {
    holds++
    update()
    return () => {
      holds--
      // Langsung, bukan bersama `remove`: `autoFocus` halaman yang menggantikannya berjalan sebelum itu.
      update()
      advance(step)
      check()
    }
  }, [step])
  return null
}

/** Selama kode halaman pertama diunduh. */
export const FirstPageLoading = () => BootHold({ step: 4 })

/**
 * Menunggu CSS aplikasi, bila browsernya sendiri tidak menahan modul untuk itu. Tidak bergantung pada
 * kejadian `load`, yang bisa terlewat; `complete` berarti tidak ada lagi yang bisa ditunggu.
 */
export function whenStyled(start: () => void): void {
  const link = document.querySelector<HTMLLinkElement>('#boot ~ link[rel="stylesheet"]')
  const isLoaded = () => {
    try {
      return !link || Boolean(link.sheet?.cssRules.length)
    } catch {
      return false // Firefox: masih dimuat
    }
  }
  const look = () => {
    if (isLoaded() || hasBootFailed() || document.readyState === 'complete') start()
    else setTimeout(look, 50)
  }
  look()
}

/** CSS-nya gagal dimuat: layar pembuka sudah mengatakannya, aplikasi tanpa gaya tidak menolong. */
export const hasBootFailed = () => screen()?.hasAttribute('data-failed') ?? false
