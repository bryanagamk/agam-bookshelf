import { Bookmark, ChevronLeft, Download, FolderPlus } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Progress } from '@/components/ui/progress'
import { usePageTitle } from '@/lib/use-page-title'
import {
  BOOKMARKS,
  BOOKS,
  HIGHLIGHTS,
  percent,
  preview,
  READABLE_ID,
  readerPath,
  statusOf,
} from './data'
import { Cover } from './sampul'

const SHELVES = ['Bacaan malam', 'Untuk Kakak', 'Favorit keluarga']
const ACTION = { unread: 'Mulai membaca', finished: 'Baca lagi' }

const downloadButton = {
  variant: 'secondary',
  size: 'icon',
  className: 'size-12 rounded-full dense:size-11',
} as const

export function Component() {
  const { id } = useParams()
  const book = BOOKS.find((item) => item.id === id) ?? BOOKS[0]
  const status = statusOf(book)
  const [shelves, setShelves] = useState(['Bacaan malam'])
  usePageTitle(book.title)
  return (
    <article>
      <div className="mb-4 md:mb-6">
        <Button asChild variant="ghost" className="-ml-3 px-3">
          <Link to={preview.home}>
            <ChevronLeft aria-hidden />
            Katalog
          </Link>
        </Button>
      </div>

      <div className="grid gap-x-12 gap-y-7 md:grid-cols-[14rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)]">
        <Cover design={book.cover} className="mx-auto w-48 rounded-lg md:w-full" />
        <div className="min-w-0 max-md:text-center">
          <h1 className="text-2xl leading-tight font-bold tracking-tight text-balance break-words md:text-3xl lg:text-4xl">
            {book.title}
          </h1>
          <p className="mt-2 text-muted-foreground md:text-lg">{book.authors.join(', ')}</p>

          <div className="mx-auto mt-6 max-w-sm md:mx-0">
            {status === 'reading' && (
              <div className="mb-4 flex items-center gap-3 text-sm">
                <Progress value={percent(book)} aria-label="Progres baca" className="h-1" />
                <span className="font-medium tabular-nums">{percent(book)}%</span>
              </div>
            )}
            <div className="flex gap-2">
              <Button asChild size="lg" className="flex-1 rounded-full">
                <Link to={readerPath()}>
                  {status === 'reading' ? `Lanjutkan · hlm. ${book.page}` : ACTION[status]}
                </Link>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="secondary"
                    size="icon"
                    className="size-12 rounded-full dense:size-11"
                    aria-label="Simpan ke rak"
                  >
                    <FolderPlus aria-hidden className="size-5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-52">
                  {SHELVES.map((name) => (
                    <DropdownMenuCheckboxItem
                      key={name}
                      checked={shelves.includes(name)}
                      onSelect={(event) => event.preventDefault()}
                      onCheckedChange={(checked) =>
                        setShelves((old) =>
                          checked ? [...old, name] : old.filter((other) => other !== name),
                        )
                      }
                    >
                      {name}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              {preview.download ? (
                <Button {...downloadButton} asChild>
                  <a href={preview.download} download="contoh-buku.pdf" aria-label="Unduh PDF">
                    <Download aria-hidden className="size-5" />
                  </a>
                </Button>
              ) : (
                <Button
                  {...downloadButton}
                  aria-label="Unduh PDF"
                  onClick={() => toast.info('Unduhan tidak tersedia di pratinjau')}
                >
                  <Download aria-hidden className="size-5" />
                </Button>
              )}
            </div>
            {book.id !== READABLE_ID && (
              <p className="mt-3 text-sm text-muted-foreground">
                Pratinjau: tombol di atas membuka isi contoh “{BOOKS[0].title}”.
              </p>
            )}
          </div>

          <p className="mt-8 max-w-prose leading-relaxed text-pretty max-md:text-left">
            {book.description}
          </p>
          <dl className="mt-6 flex flex-wrap gap-x-8 gap-y-3 text-sm max-md:text-left">
            <Fact label="Halaman">{book.pages}</Fact>
            <Fact label="Terbit">{book.year}</Fact>
            <Fact label="Tag">{book.tags.join(', ')}</Fact>
            {shelves.length > 0 && <Fact label="Rak">{shelves.join(', ')}</Fact>}
          </dl>
        </div>
      </div>

      {book.id === READABLE_ID && <Annotations />}
    </article>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-medium">{children}</dd>
    </div>
  )
}

function Annotations() {
  return (
    <section aria-labelledby="anotasi" className="mt-12 md:mt-16">
      <h2 id="anotasi" className="text-xl font-bold tracking-tight">
        Yang Anda tandai
      </h2>
      <ul className="mt-5 grid gap-x-10 gap-y-6 md:grid-cols-2 lg:grid-cols-3">
        {HIGHLIGHTS.map((item) => (
          <li key={item.id}>
            <Link
              to={readerPath(item.page)}
              className="group block border-l-3 pl-4 outline-offset-4"
              style={{ borderColor: `var(--highlight-${item.color})` }}
            >
              <span className="line-clamp-4 leading-relaxed group-hover:underline">
                {item.text}
              </span>
              {item.note && (
                <span className="mt-1.5 block text-sm text-muted-foreground">{item.note}</span>
              )}
              <span className="mt-1.5 block text-sm font-medium text-muted-foreground tabular-nums">
                Halaman {item.page}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-6 flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
        <Bookmark aria-hidden className="size-4" />
        Bookmark di
        {BOOKMARKS.map((page) => (
          <Button key={page} asChild variant="link" size="sm" className="px-2 dense:px-1.5">
            <Link to={readerPath(page)}>hlm. {page}</Link>
          </Button>
        ))}
      </p>
    </section>
  )
}
