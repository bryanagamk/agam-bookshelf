export const uploadPath = '/admin/upload'
export const usersPath = '/admin/users'

/** Aktivitas baca satu pengguna. Hanya id yang boleh ada di alamatnya, bukan nama atau judul. */
export const userPath = (userId: number, tab?: 'shelves' | 'annotations') =>
  `${usersPath}/${userId}${tab ? `?tab=${tab}` : ''}`
export const userShelfPath = (userId: number, shelfId: number) =>
  `${usersPath}/${userId}/shelves/${shelfId}`
export const userAnnotationsPath = (userId: number, bookId: number) =>
  `${usersPath}/${userId}/annotations/${bookId}`
export const isUserPath = (path: string) => path.startsWith(`${usersPath}/`)
export const collectionPath = '/admin/books'
