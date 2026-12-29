// Layar pembuka (`#boot` di index.html) selama aplikasinya sendiri belum berjalan. Sengaja file
// terpisah, bukan script inline, agar lolos CSP `script-src 'self'`. Setelah itu src/app/boot.ts yang
// memajukan bilahnya dan membuang layar ini; bila file ini gagal dimuat, itu tetap berjalan.
;(function () {
  var boot = document.getElementById('boot')
  var bar = boot.querySelector('progress')
  var ours = location.origin + '/assets/'

  // Dihitung sejak aplikasi dibuka, bukan sejak HTML-nya sampai: service worker bisa menunggu server.
  boot.style.setProperty('--waited', Math.round(performance.now()) + 'ms')

  // Tautannya sendiri sudah memuat ulang, tetapi membuang `#…` dari alamat undangan.
  boot.querySelector('a').addEventListener('click', function (event) {
    event.preventDefault()
    location.reload()
  })

  // `load` dan `error` milik elemen tidak menggelembung, jadi ditangkap di jalan turun.
  document.addEventListener('load', onLoad, true)
  window.addEventListener('error', onError, true)

  function onLoad(event) {
    if (event.target.rel === 'stylesheet' && bar.value < 2) bar.value = 2
  }

  function onError(event) {
    if (!boot.isConnected) return window.removeEventListener('error', onError, true)
    var target = event.target
    // Sesudah aplikasi berjalan (3), berkas yang gagal ditangani halamannya: app/status-pages.tsx.
    var isAppFile =
      bar.value < 3 &&
      (target.rel === 'stylesheet' || target.type === 'module') &&
      String(target.href || target.src).indexOf(ours) === 0
    var isCrash = target === window && String(event.filename).indexOf(ours) === 0
    if (isAppFile || isCrash) boot.setAttribute('data-failed', '')
  }
})()
