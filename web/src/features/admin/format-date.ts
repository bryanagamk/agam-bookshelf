const date = new Intl.DateTimeFormat('id', { day: 'numeric', month: 'short', year: 'numeric' })

/** Mis. "31 Des 2026", menurut zona waktu perangkat. */
export const formatDate = (iso: string) => date.format(new Date(iso))
