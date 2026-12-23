/** Untuk tombol yang hilang setelah ditekan: fokus tidak boleh jatuh ke <body>. */
export const focusMain = () => document.getElementById('main')?.focus({ preventScroll: true })
