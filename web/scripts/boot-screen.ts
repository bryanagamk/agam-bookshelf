import type { Plugin } from 'vite'
import { startupLinks } from './startup-images.ts'

const APP_FILES = /\n\s*<(?:script type="module"[^>]*><\/script|link rel="stylesheet"[^>]*)>/g

/**
 * Memindahkan CSS dan JavaScript aplikasi dari `<head>`, tempat Vite menaruhnya, ke akhir `<body>`.
 * CSS di `<head>` menahan seluruh halaman, juga layar pembukanya. Browser tetap menemukan dan
 * mengunduh keduanya sejak awal.
 */
export function moveAppFiles(html: string): string {
  const files = html.match(APP_FILES)
  if (files?.length !== 2) throw new Error('index.html harus memuat satu CSS dan satu JavaScript')
  // CSS dulu: JavaScript sesudahnya menunggunya, jadi aplikasi tidak pernah tampil tanpa gaya.
  const inOrder = files.toSorted((a) => (a.includes('stylesheet') ? -1 : 1))
  return html.replace(APP_FILES, '').replace(/\n\s*<\/body>/, (end) => inOrder.join('') + end)
}

/** Layar pembuka: index.html, public/boot.js, src/app/boot.ts. */
export function bootScreen(): Plugin {
  return {
    name: 'agam-boot-screen',
    apply: 'build',
    transformIndexHtml: { order: 'post', handler: (html) => ({ html: moveAppFiles(html), tags: startupLinks() }) },
  }
}
