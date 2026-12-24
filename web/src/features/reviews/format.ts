const count = new Intl.NumberFormat('id')
export const formatCount = (value: number) => count.format(value)

const rating = new Intl.NumberFormat('id', { maximumFractionDigits: 1 })
export const formatRating = (value: number) => rating.format(value)
