import { useState } from 'react'
import type { components } from '@/api/schema'
import { cn } from '@/lib/utils'
import './book-cover.css'

interface BookCoverProps {
  book: Pick<components['schemas']['Book'], 'id' | 'title' | 'authors' | 'cover_url'>
  /** Untuk sampul yang pasti langsung terlihat. */
  eager?: boolean
  className?: string
}

/** Warna kain jilid untuk buku tanpa sampul; kontras huruf kremnya minimal 4,5:1. */
const CLOTH = ['#2f5d50', '#2f4a66', '#6b3f52', '#7d5228', '#4b5560']

/**
 * Rasio 2:3. Hiasan: judul bukunya selalu tertulis juga sebagai teks di dekatnya. Di dalam
 * `group/cover` dengan `data-marked`, sampul pengganti memberi tempat untuk tanda di bawahnya.
 */
export function BookCover({ book, eager = false, className }: BookCoverProps) {
  const [failed, setFailed] = useState<string | null>(null)
  const [wide, setWide] = useState(false)
  const src = book.cover_url
  return (
    <span
      aria-hidden
      className={cn('agam-cover block aspect-2/3 overflow-hidden rounded-md bg-track', className)}
    >
      {src && src !== failed ? (
        <img
          src={src}
          alt=""
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          // PDF mendatar (mis. slide) tampil utuh, bukan terpotong separuh.
          className={cn('size-full', wide ? 'object-contain' : 'object-cover')}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
            setWide(naturalWidth > naturalHeight)
          }
          onError={() => setFailed(src)}
        />
      ) : (
        <ClothCover book={book} />
      )}
    </span>
  )
}

function ClothCover({ book }: Pick<BookCoverProps, 'book'>) {
  return (
    <span className="@container block size-full" style={{ background: CLOTH[book.id % 5] }}>
      <span className="flex size-full flex-col justify-between px-[11cqw] py-[12cqw] text-left text-[#f6efe0] group-data-marked/cover:pb-10">
        <span className="line-clamp-6 text-[11cqw] leading-[1.2] font-bold break-words @max-[5rem]:hidden">
          {book.title}
        </span>
        <span className="line-clamp-2 text-[7cqw] leading-snug break-words @max-[5rem]:hidden">
          {book.authors.join(', ')}
        </span>
        {/* Terlalu kecil untuk dibaca: cukup huruf pertamanya. */}
        <span className="m-auto text-[52cqw] leading-none font-bold @min-[5rem]:hidden">
          {[...book.title.trim()][0]?.toUpperCase()}
        </span>
      </span>
    </span>
  )
}
