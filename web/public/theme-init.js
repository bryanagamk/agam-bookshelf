// Memasang tema sebelum halaman digambar supaya tidak berkedip. Sengaja file terpisah, bukan
// script inline, agar lolos CSP `script-src 'self'`. Logikanya harus sama dengan src/app/theme.ts
// (dijaga oleh src/app/theme.test.ts).
;(function () {
  var preference = null
  try {
    preference = localStorage.getItem('agam.theme')
  } catch (e) {
    // localStorage diblokir: ikuti sistem.
  }
  var dark =
    preference === 'dark' ||
    (preference !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  var root = document.documentElement
  root.dataset.theme = dark ? 'dark' : 'light'
  root.style.colorScheme = dark ? 'dark' : 'light'
  var meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.content = dark ? '#1c1917' : '#fafaf9'
})()
