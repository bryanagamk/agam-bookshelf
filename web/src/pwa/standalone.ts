/** `standalone` hanya ada di iPhone dan iPad. */
const ios = () => (navigator as Navigator & { standalone?: boolean }).standalone

export const isIos = () => ios() !== undefined && navigator.maxTouchPoints > 0

/** Dibuka dari layar utama, tanpa bilah browser. */
export const isStandalone = () =>
  ios() === true || window.matchMedia('(display-mode: standalone)').matches

/**
 * Di layar utama iPhone, unduhan membuka pratinjau tanpa jalan kembali (WebKit 236943 dan 290847),
 * jadi berkas disimpan dengan cara lain di sana.
 */
export const isIosStandalone = () => ios() === true
