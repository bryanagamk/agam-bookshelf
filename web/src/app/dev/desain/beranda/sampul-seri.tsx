import literataItalic from '@fontsource-variable/literata/files/literata-latin-wght-italic.woff2?url'
import literata from '@fontsource-variable/literata/files/literata-latin-wght-normal.woff2?url'
import jakarta from '@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2?url'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CoverSvg, type CoverDesign } from '../sampul'

const repeat = (count: number, draw: (index: number) => ReactNode) =>
  Array.from({ length: count }, (_, index) => draw(index))

/** Satu tata letak per seri, supaya bukunya terlihat sekeluarga. Semua judul dan nama rekaan. */
const map = (
  number: number,
  title: [string, string],
  paper: string,
  ink: string,
  art: ReactNode,
  signature = ink,
): CoverDesign => ({
  paper,
  ink,
  art,
  lines: [
    { y: 28, text: `JURU PETA SELAT  ${number}`, size: 9.5, sans: true, weight: 700, spacing: 1 },
    { y: 62, text: title[0], size: 24.5, weight: 700 },
    { y: 90, text: title[1], size: 24.5, weight: 700 },
    { y: 284, text: 'Arga Wicaksana', size: 12, italic: true, fill: signature },
  ],
})

const alley = (
  number: number,
  title: [string, string],
  paper: string,
  ink: string,
  art: ReactNode,
): CoverDesign => ({
  paper,
  ink,
  art: (
    <>
      {art}
      <circle cx="172" cy="30" r="15" fill={ink} />
    </>
  ),
  lines: [
    { y: 26, text: 'Detektif', size: 12, sans: true, weight: 600 },
    { y: 41, text: 'Gang Kenanga', size: 12, sans: true, weight: 600 },
    { y: 35.5, x: 172, middle: true, text: String(number), size: 16, sans: true, weight: 800, fill: paper },
    { y: 78, text: title[0], size: 25, sans: true, weight: 800 },
    { y: 104, text: title[1], size: 25, sans: true, weight: 800 },
    { y: 286, text: 'Sekar Maheswari', size: 11, sans: true, weight: 600 },
  ],
})

const yard = (
  number: number,
  title: [string, string],
  paper: string,
  band: string,
  art: ReactNode,
): CoverDesign => ({
  paper,
  ink: '#1c2b27',
  art: (
    <>
      {art}
      <path d="M0 214h200v86H0z" fill={band} />
    </>
  ),
  lines: [
    { y: 242, text: title[0], size: 22, weight: 700, fill: '#fffaf0' },
    { y: 266, text: title[1], size: 22, weight: 700, fill: '#fffaf0' },
    { y: 286, text: `Sains dari Halaman ${number} · Tirta Lesmana`, size: 9, sans: true, fill: '#fffaf0' },
  ],
})

const DESIGNS: Record<number, CoverDesign> = {
  1: map(1, ['Peta yang', 'Basah'], '#e8dcc0', '#1f3b3a', (
    <g fill="none" stroke="#2f7d78" strokeWidth="1.8">
      {repeat(6, (i) => (
        <path
          key={i}
          transform={`translate(${100 + i * 3} ${186 - i * 2}) scale(${1 - i * 0.16})`}
          vectorEffect="non-scaling-stroke"
          d="M-78 6c-4-44 30-70 66-66s28 18 56 22 42 26 34 52-32 24-56 38-94 6-100-46z"
        />
      ))}
      <path d="M0 250 60 212l44 20 96-74" stroke="#c8553d" strokeWidth="2.5" strokeDasharray="7 6" />
      <path d="m98 226 12 12m0-12-12 12" stroke="#c8553d" strokeWidth="4" />
    </g>
  )),
  2: map(2, ['Kompas', 'Tanpa Utara'], '#17384a', '#f1e6cf', (
    <g transform="translate(100 186)">
      <circle r="66" fill="none" stroke="#f1e6cf" strokeWidth="2" />
      <circle r="56" fill="none" stroke="#f1e6cf" strokeWidth="1" opacity=".5" />
      {repeat(24, (i) => (
        <path key={i} d="M0-66v8" stroke="#f1e6cf" strokeWidth="1.5" transform={`rotate(${i * 15})`} />
      ))}
      <g transform="rotate(38)">
        <path d="M0-50 11 0h-22z" fill="#e0694a" />
        <path d="M0 50 11 0h-22z" fill="#f1e6cf" />
      </g>
      <circle r="5" fill="#17384a" />
    </g>
  )),
  3: map(3, ['Pulau di', 'Luar Garis'], '#c9583b', '#fff1dc', (
    <>
      <path d="M0 196h200v104H0z" fill="#a4412a" />
      {repeat(5, (i) => (
        <path
          key={i}
          d={`M${36 + i * 13} 196q${64 - i * 13} ${-92 + i * 19} ${128 - i * 26} 0z`}
          fill={['#f3c98b', '#e9ab62', '#7d9a6a', '#567a5a', '#355a47'][i]}
        />
      ))}
      <path d="M22 214h156M44 228h112M66 242h68" stroke="#f3c98b" strokeWidth="2.5" />
    </>
  )),
  4: map(4, ['Mercu di', 'Ujung Karang'], '#efc466', '#23302e', (
    <>
      <path d="m112 142 88-34v66z" fill="#fff3cf" />
      <path d="M92 130h26l8 110H84z" fill="#fbf5e6" />
      <path d="M90 158h30l2 22H88zM86 202h38l2 22H85z" fill="#c8553d" />
      <path d="M90 118h30v14H90zM94 118l11-13 11 13z" fill="#23302e" />
      <path d="M0 262q30-34 72-28t62 2 66 24v40H0z" fill="#2c5f63" />
    </>
  ), '#fbf5e6'),
  5: alley(1, ['Sepeda yang', 'Hilang'], '#f4d35e', '#23313f', (
    <>
      <path d="M0 236h200v64H0z" fill="#e8b93c" />
      <g fill="none" stroke="#23313f" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="56" cy="212" r="29" />
        <circle cx="146" cy="212" r="29" />
        <path d="m56 212 24-44h50l16 44M80 168l22 44 28-44M56 212h46M74 156h16M130 168l-5-16h14" stroke="#c8402f" />
      </g>
    </>
  )),
  6: alley(2, ['Surat Tanpa', 'Perangko'], '#2f7f79', '#fdf3dd', (
    <g transform="rotate(-7 100 190)">
      <path d="M28 138h144v98H28z" fill="#fdf3dd" />
      <path d="m28 138 72 58 72-58" fill="none" stroke="#d95d39" strokeWidth="4" />
      <path d="M140 204h22v22h-22z" fill="none" stroke="#d95d39" strokeWidth="2.5" strokeDasharray="4 4" />
      <path d="M42 214h54M42 224h36" stroke="#2f7f79" strokeWidth="3" />
    </g>
  )),
  7: alley(3, ['Rumah', 'Nomor Tujuh'], '#28304d', '#f6e7c5', (
    <>
      <path d="M0 246h200v54H0z" fill="#1a2038" />
      <path d="M40 246v-74l60-44 60 44v74z" fill="#4a5480" />
      <path d="m30 178 70-52 70 52" fill="none" stroke="#d95d39" strokeWidth="8" />
      <path d="M86 176h28v30H86z" fill="#ffd166" />
      <path d="M100 176v30M86 191h28" stroke="#28304d" strokeWidth="2.5" />
      <path d="M56 208h22v38H56z" fill="#28304d" />
    </>
  )),
  8: yard(1, ['Mengapa', 'Hujan Turun'], '#cfe3ea', '#2c5a78', (
    <>
      <path d="M46 104a30 30 0 0 1 8-58 40 40 0 0 1 74-4 32 32 0 0 1 28 62z" fill="#fffaf0" />
      {repeat(12, (i) => (
        <path
          key={i}
          d={`M${40 + (i % 6) * 24} ${122 + Math.floor(i / 6) * 42 + (i % 2) * 14}v18`}
          stroke="#2c5a78"
          strokeWidth="6"
          strokeLinecap="round"
        />
      ))}
    </>
  )),
  9: yard(2, ['Rahasia', 'di Balik Akar'], '#eadfc8', '#5a4030', (
    <>
      <path d="M0 100h200v120H0z" fill="#8a6547" />
      <path d="M100 100V36" stroke="#3f6b45" strokeWidth="6" />
      <path d="M100 62C76 62 62 48 58 26c26 0 40 12 42 36zM100 76c22 0 36-12 40-32-24 0-38 10-40 32z" fill="#5c9159" />
      <g fill="none" stroke="#eadfc8" strokeWidth="4" strokeLinecap="round">
        <path d="M100 100v92M100 118c-20 10-34 24-42 52M100 118c20 10 36 22 44 50M100 148c-10 10-18 22-20 42M100 148c12 10 18 20 22 40" />
      </g>
    </>
  )),
  10: yard(3, ['Membaca', 'Langit Malam'], '#1d2847', '#7a3f5c', (
    <>
      <circle cx="148" cy="52" r="24" fill="#f6e2a8" />
      <circle cx="138" cy="45" r="21" fill="#1d2847" />
      <path d="m30 60 40 34 44-14 30 46-52 34-36-22z" fill="none" stroke="#8ea3d6" strokeWidth="1.5" />
      {[[30, 60], [70, 94], [114, 80], [144, 126], [92, 160], [56, 138], [24, 172], [172, 176], [94, 30]].map(
        ([x, y]) => (
          <circle key={x} cx={x} cy={y} r="4.5" fill="#fffaf0" />
        ),
      )}
    </>
  )),
  11: {
    paper: '#f6efe2',
    ink: '#7b2d1d',
    art: (
      <>
        <circle cx="100" cy="176" r="66" fill="#d8e4df" />
        <circle cx="100" cy="176" r="50" fill="#f6efe2" />
        <path d="M56 176c22-30 58-30 78-4l18-16v40l-18-16c-20 26-56 26-78-4z" fill="#d9713f" />
        <circle cx="74" cy="170" r="4" fill="#f6efe2" />
      </>
    ),
    lines: [
      { y: 48, text: 'Dapur Pesisir', size: 23.5, middle: true, weight: 700 },
      { y: 70, text: 'resep dari dermaga', size: 13, middle: true, italic: true },
      { y: 280, text: 'Laksmi Danuarta', size: 12, middle: true },
    ],
  },
  12: {
    paper: '#1f5c4d',
    ink: '#f7f1de',
    art: (
      <>
        {repeat(5, (i) => (
          <ellipse key={i} cx="74" cy={246 - i * 15} rx="38" ry="12" fill={i % 2 ? '#e9b44c' : '#f4cf7d'} />
        ))}
        {repeat(3, (i) => (
          <ellipse key={i} cx="142" cy={246 - i * 15} rx="32" ry="11" fill={i % 2 ? '#e9b44c' : '#f4cf7d'} />
        ))}
      </>
    ),
    lines: [
      { y: 52, text: 'Menabung', size: 30, sans: true, weight: 800 },
      { y: 84, text: 'Berdua', size: 30, sans: true, weight: 800 },
      { y: 108, text: 'Bimo & Ayu Prakasa', size: 11.5, sans: true },
    ],
  },
  13: {
    paper: '#f2b9a0',
    ink: '#3a2136',
    art: (
      <>
        <circle cx="136" cy="152" r="40" fill="#f7e3b5" />
        <path d="M0 192q60-40 112-14t88-10v132H0z" fill="#a5566a" />
        <path d="M0 226h200v74H0z" fill="#3a2136" />
        <path d="M0 206h138q18 0 26 22H0z" fill="#f7f0e2" />
        {repeat(5, (i) => (
          <path key={i} d={`M${8 + i * 26} 211h17v9H${8 + i * 26}z`} fill="#3a2136" />
        ))}
      </>
    ),
    lines: [
      { y: 52, text: 'Kereta', size: 34, italic: true, weight: 500 },
      { y: 86, text: 'Paling Pagi', size: 30, italic: true, weight: 500 },
      { y: 282, text: 'NARA PUSPITASARI', size: 10, spacing: 1.2, fill: '#f7e3b5' },
    ],
  },
}

async function base64(url: string): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer())
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
}

/** SVG di dalam `<img>` tidak bisa memakai huruf halaman, jadi hurufnya ikut di dalamnya. */
const fonts = (
  await Promise.all(
    [
      ['Literata', 'normal', literata],
      ['Literata', 'italic', literataItalic],
      ['Plus Jakarta Sans', 'normal', jakarta],
    ].map(
      async ([family, style, url]) =>
        `@font-face{font-family:'${family}';font-style:${style};font-weight:200 900;src:url(data:font/woff2;base64,${await base64(url)}) format('woff2')}`,
    ),
  )
).join('')

/** Alamat gambar per id buku, supaya `BookCover` yang asli bisa dipakai. */
export const COVER_URLS = Object.fromEntries(
  Object.entries(DESIGNS).map(([id, design]) => {
    const svg = renderToStaticMarkup(
      <CoverSvg design={design}>
        <style dangerouslySetInnerHTML={{ __html: fonts }} />
      </CoverSvg>,
    ).replace('<svg ', '<svg width="400" height="600" ')
    return [id, URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))]
  }),
)
