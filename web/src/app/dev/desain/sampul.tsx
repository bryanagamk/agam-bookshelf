import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import '@/components/book-cover.css'
import './sampul.css'

interface Line {
  y: number
  x?: number
  text: string
  size: number
  /** Bawaannya rata kiri di x=16. */
  middle?: boolean
  italic?: boolean
  sans?: boolean
  weight?: number
  spacing?: number
  fill?: string
}

export interface CoverDesign {
  paper: string
  ink: string
  art: ReactNode
  lines: Line[]
}

const repeat = (count: number, draw: (index: number) => ReactNode) =>
  Array.from({ length: count }, (_, index) => draw(index))

/** Sampul karangan sendiri, digambar dengan SVG. Bukan sampul terbitan mana pun. */
const COVERS: Record<string, CoverDesign> = {
  muson: {
    paper: '#e9b872',
    ink: '#33200f',
    art: (
      <>
        <circle cx="138" cy="118" r="37" fill="#c8553d" />
        <path d="M0 178q25-14 50 0t50 0 50 0 50 0v122H0z" fill="#2d6a6a" />
        <path d="M0 204q25-14 50 0t50 0 50 0 50 0v96H0z" fill="#1f4e54" />
        <path d="M0 232q25-14 50 0t50 0 50 0 50 0v68H0z" fill="#16383f" />
        <path d="M52 176h62l-12 17H66z" fill="#3b2417" />
        <path d="M80 173V96l34 70z" fill="#fbf3e2" />
        <path d="M76 173v-62l-24 56z" fill="#f3dfb8" />
      </>
    ),
    lines: [
      { y: 38, text: 'Angin Muson', size: 25, weight: 700 },
      { y: 60, text: 'dan Kota Pelabuhan', size: 15, italic: true },
      { y: 282, text: 'RATNA WULANDARI', size: 10, spacing: 0.6, fill: '#f3dfb8' },
    ],
  },
  siti: {
    paper: '#7c2036',
    ink: '#f8e3cf',
    art: (
      <>
        {repeat(5, (i) => (
          <circle
            key={i}
            cx="100"
            cy="176"
            r={26 + i * 15}
            fill="none"
            stroke="#e0a458"
            strokeWidth={i % 2 ? 1 : 3}
          />
        ))}
        {repeat(12, (i) => (
          <ellipse
            key={i}
            cx="100"
            cy="124"
            rx="9"
            ry="24"
            fill={i % 2 ? '#d9713f' : '#f2c57c'}
            transform={`rotate(${i * 30} 100 176)`}
          />
        ))}
        <circle cx="100" cy="176" r="17" fill="#f8e3cf" />
      </>
    ),
    lines: [
      { y: 46, text: 'Sitti Nurbaya', size: 26, middle: true, weight: 600 },
      { y: 66, text: 'Kasih Tak Sampai', size: 12, middle: true, italic: true },
      { y: 284, text: 'Marah Rusli', size: 12, middle: true },
    ],
  },
  layar: {
    paper: '#f3efe4',
    ink: '#1b2a49',
    art: (
      <>
        <path d="M0 96h200v204H0z" fill="#3e6fb0" />
        <path d="M30 262 96 104v158z" fill="#f3efe4" />
        <path d="M104 262V126l62 136z" fill="#f2b134" />
        <path d="M18 268h162l-20 18H38z" fill="#1b2a49" />
      </>
    ),
    lines: [
      { y: 42, text: 'LAYAR', size: 34, sans: true, weight: 800 },
      { y: 66, text: 'TERKEMBANG', size: 23.5, sans: true, weight: 800 },
      { y: 84, text: 'Sutan Takdir Alisjahbana', size: 10.5, sans: true },
    ],
  },
  kartini: {
    paper: '#1d2a26',
    ink: '#f4ead2',
    art: (
      <>
        <circle cx="100" cy="196" r="60" fill="#f2b84b" />
        {repeat(17, (i) => (
          <path
            key={i}
            d="M100 124v-20"
            stroke="#f2b84b"
            strokeWidth="3"
            strokeLinecap="round"
            transform={`rotate(${i * 11.25 - 90} 100 196)`}
          />
        ))}
        <path d="M0 196h200v104H0z" fill="#121b18" />
        <path
          d="M0 214h200M20 228h160M44 242h112"
          stroke="#f2b84b"
          strokeWidth="1.5"
          opacity=".6"
        />
      </>
    ),
    lines: [
      { y: 40, text: 'Habis Gelap', size: 21, middle: true, weight: 500 },
      { y: 66, text: 'Terbitlah Terang', size: 21, middle: true, weight: 500 },
      { y: 282, text: 'R.A. KARTINI', size: 11, middle: true, spacing: 2 },
    ],
  },
  asuhan: {
    paper: '#d8dfd0',
    ink: '#26352b',
    art: (
      <>
        <path d="M0 0h100v300H0z" fill="#b84a39" />
        <circle cx="100" cy="150" r="48" fill="#d8dfd0" />
        <path d="M100 102a48 48 0 0 1 0 96z" fill="#b84a39" />
      </>
    ),
    lines: [
      { y: 50, text: 'Salah', size: 27, fill: '#fbf3e6', weight: 700 },
      { y: 244, text: 'Asuhan', size: 22, weight: 700 },
      { y: 280, text: 'Abdoel Moeis', size: 11, fill: '#fbf3e6' },
    ].map((line, index) => (index === 1 ? { ...line, x: 104 } : line)),
  },
  kapal: {
    paper: '#0f2d4a',
    ink: '#f1e9da',
    art: (
      <>
        {repeat(9, (i) => (
          <path
            key={i}
            d={`M0 ${188 + i * 13}q12.5-9 25 0t25 0 25 0 25 0 25 0 25 0 25 0 25 0`}
            fill="none"
            stroke="#5fa3c7"
            strokeWidth="2"
            opacity={1 - i * 0.09}
          />
        ))}
        <g transform="rotate(-24 110 160)">
          <path d="M44 150h134l-18 28H60z" fill="#f1e9da" />
          <path d="M78 130h66v18H78z" fill="#d6cbb4" />
          <path d="M92 104h12v26H92zM118 104h12v26h-12z" fill="#d1503f" />
        </g>
        <path d="M0 192q12.5-9 25 0t25 0 25 0 25 0 25 0 25 0 25 0 25 0v20H0z" fill="#0f2d4a" />
      </>
    ),
    lines: [
      { y: 34, text: 'Tenggelamnya Kapal', size: 16, weight: 600 },
      { y: 56, text: 'van der Wijck', size: 21, italic: true },
      { y: 78, text: 'HAMKA', size: 11, spacing: 3 },
    ],
  },
  belenggu: {
    paper: '#efe6d8',
    ink: '#201a17',
    art: (
      <g fill="none" stroke="#201a17" strokeWidth="13">
        <rect x="70" y="70" width="60" height="78" rx="30" />
        <rect x="70" y="128" width="60" height="78" rx="30" stroke="#c23b22" />
        <rect x="70" y="186" width="60" height="78" rx="30" />
      </g>
    ),
    lines: [
      { y: 44, text: 'Belenggu', size: 31, middle: true, weight: 800 },
      { y: 287, text: 'Armijn Pane', size: 12, middle: true, italic: true },
    ],
  },
  madilog: {
    paper: '#f2c230',
    ink: '#191919',
    art: (
      <>
        <path d="M0 110h200v80H0z" fill="#191919" />
        <circle cx="42" cy="150" r="26" fill="#d9322b" />
        <path d="M76 124h50v52H76z" fill="#f7f2e4" />
        <path d="m140 176 24-52 24 52z" fill="#2f7fb8" />
      </>
    ),
    lines: [
      { y: 60, text: 'MADILOG', size: 38, sans: true, weight: 800 },
      { y: 84, text: 'Materialisme, Dialektika, Logika', size: 10.2, sans: true, weight: 600 },
      { y: 280, text: 'Tan Malaka', size: 17, sans: true, weight: 700 },
    ],
  },
  multatuli: {
    paper: '#51624a',
    ink: '#f7efdc',
    art: (
      <>
        <path d="M56 300c-6-70 6-120 44-190" fill="none" stroke="#2c3828" strokeWidth="5" />
        {repeat(7, (i) => (
          <g key={i} transform={`translate(${58 + i * 5.5 + (i > 4 ? 3 : 0)} ${272 - i * 24})`}>
            <path d="M0 0c16-26 44-26 62-12-16 18-42 24-62 12z" fill="#8fa77c" />
            <path d="M0 4c-14-22-34-22-50-10 12 16 34 20 50 10z" fill="#71895f" />
            <circle cx="5" cy="2" r="5.5" fill="#c8402f" />
          </g>
        ))}
      </>
    ),
    lines: [
      { y: 42, text: 'Max Havelaar', size: 24, weight: 600 },
      { y: 62, text: 'Multatuli', size: 14, italic: true },
    ],
  },
  azab: {
    paper: '#c9b6d6',
    ink: '#2d1b3d',
    art: (
      <>
        <path d="M0 210 46 150l34 40 46-74 74 94v90H0z" fill="#6b4a86" />
        <path d="m0 244 60-46 44 34 50-40 46 38v70H0z" fill="#43285c" />
        <circle cx="152" cy="92" r="15" fill="#fdf6e9" />
      </>
    ),
    lines: [
      { y: 40, text: 'Azab dan', size: 25, italic: true },
      { y: 67, text: 'Sengsara', size: 30, weight: 700 },
      { y: 282, text: 'Merari Siregar', size: 12, fill: '#f1e6f7' },
    ],
  },
  keuangan: {
    paper: '#fbf7ee',
    ink: '#173f35',
    art: (
      <>
        {[60, 92, 76, 118, 146].map((height, i) => (
          <rect
            key={i}
            x={18 + i * 34}
            y={270 - height}
            width="26"
            height={height}
            rx="4"
            fill={['#f0a35e', '#2f7d68', '#f3cf7a', '#2f7d68', '#d9603b'][i]}
          />
        ))}
        <path d="M0 270h200v30H0z" fill="#173f35" />
      </>
    ),
    lines: [
      { y: 36, text: 'Pengantar Ekonomi', size: 17.5, sans: true, weight: 800 },
      { y: 58, text: 'Rumah Tangga', size: 17.5, sans: true, weight: 800 },
      { y: 78, text: 'untuk Keluarga Muda', size: 12, sans: true },
      { y: 289, text: 'Nadia Prameswari & Bagus Hartono', size: 9, sans: true, fill: '#fbf7ee' },
    ],
  },
  dapur: {
    paper: '#f4d8c6',
    ink: '#5b2314',
    art: (
      <>
        <path d="M38 178h124c0 52-24 78-62 78s-62-26-62-78z" fill="#b5482a" />
        <path d="M30 170h140v14H30z" fill="#7a2c18" />
        <path
          d="M70 156c-12-16 10-22 0-40M100 156c-12-16 10-22 0-40M130 156c-12-16 10-22 0-40"
          fill="none"
          stroke="#fff6ec"
          strokeWidth="6"
          strokeLinecap="round"
        />
        <path d="M56 204h88" stroke="#f0b27a" strokeWidth="5" strokeDasharray="10 8" />
      </>
    ),
    lines: [
      { y: 42, text: 'Dapur Nenek', size: 27, middle: true, weight: 700 },
      { y: 63, text: 'Resep Sepanjang Musim', size: 12, middle: true, italic: true },
      { y: 284, text: 'Keluarga Agam', size: 11, middle: true },
    ],
  },
}

/** Rasio 2:3. Hiasan: judulnya selalu tertulis juga sebagai teks di dekatnya. */
export function Cover({ design, className }: { design: string; className?: string }) {
  return (
    <span className={cn('agam-cover block aspect-2/3 overflow-hidden rounded-md', className)}>
      <CoverSvg design={COVERS[design]} className="block size-full" />
    </span>
  )
}

export function CoverSvg({
  design: { paper, ink, art, lines },
  className,
  children,
}: {
  design: CoverDesign
  className?: string
  children?: ReactNode
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 200 300"
      aria-hidden="true"
      className={className}
    >
      {children}
      <rect width="200" height="300" fill={paper} />
      {art}
      {lines.map((line, index) => (
        <text
          key={index}
          x={line.x ?? (line.middle ? 100 : 16)}
          y={line.y}
          textAnchor={line.middle ? 'middle' : 'start'}
          fontSize={line.size}
          fontFamily={line.sans ? 'Plus Jakarta Sans' : 'Literata'}
          fontStyle={line.italic ? 'italic' : undefined}
          fontWeight={line.weight ?? 400}
          letterSpacing={line.spacing}
          fill={line.fill ?? ink}
        >
          {line.text}
        </text>
      ))}
    </svg>
  )
}
