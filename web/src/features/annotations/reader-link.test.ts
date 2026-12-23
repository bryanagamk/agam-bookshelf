import { expect, it } from 'vitest'
import { readerLinkTo, readReaderLink } from './reader-link'

it('leads to an annotation and back', () => {
  const link = readerLinkTo(3, 12, { type: 'highlight', id: 9 })
  expect(link).toBe('/read/3?page=12&highlight=9')
  expect(readReaderLink(link.split('?')[1])).toEqual({ page: 12, key: 'h9' })
  expect(readReaderLink('page=7&note=5')).toEqual({ page: 7, key: 'n5' })
})

it('ignores what it does not understand', () => {
  for (const search of ['', 'page=0', 'page=-1', 'page=1e9', 'highlight=9'])
    expect(readReaderLink(search)).toBeNull()
  expect(readReaderLink('page=7&highlight=x')).toEqual({ page: 7, key: null })
})
