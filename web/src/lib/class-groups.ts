import { validators as is, type Config } from 'tailwind-merge'

/**
 * Kelas Tailwind yang saling menggantikan, untuk `cn`. Ini `getDefaultConfig` milik tailwind-merge
 * tanpa kelompok yang tidak dipakai aplikasi ini; seluruhnya menambah beberapa KB ke setiap halaman.
 *
 * Kelompok yang ada di sini lengkap nilainya, dan yang awalannya sama berurutan seperti aslinya. Kelas dari kelompok
 * lain tidak akan digabung dengan benar, dan `class-groups.test.ts` gagal bila ada yang memakainya:
 * salin kelompoknya dari `default-config.ts` milik tailwind-merge.
 */
type Scale = readonly unknown[]

const ANY = [is.isArbitraryVariable, is.isArbitraryValue]
const COLOR = [is.isAny]
const SPACING = [...ANY, 'px', is.isNumber]
const INSET = [is.isFraction, 'full', 'auto', ...SPACING]
const MARGIN = ['auto', ...SPACING]
const SIZE = [
  ...[is.isFraction, 'auto', 'full', 'dvw', 'dvh', 'lvw', 'lvh', 'svw', 'svh', 'min', 'max', 'fit'],
  ...SPACING,
]
const WIDTH = [is.isTshirtSize, 'screen', ...SIZE]
const HEIGHT = ['screen', 'lh', ...SIZE]
const LENGTH = [is.isArbitraryVariableLength, is.isArbitraryLength]
const LINE_WIDTH = ['', is.isNumber, ...LENGTH]
const LINE_STYLE = ['solid', 'dashed', 'dotted', 'double']
const RADIUS = ['', 'none', 'full', is.isTshirtSize, ...ANY]
const BLUR = RADIUS.filter((value) => value !== 'full')
const OVERFLOW = ['auto', 'hidden', 'clip', 'visible', 'scroll']
const TRACKS = [is.isInteger, 'none', 'subgrid', ...ANY]
const AUTO_TRACKS = ['auto', 'min', 'max', 'fr', is.isNumber, ...ANY]
const LINE = [is.isInteger, 'auto', ...ANY]
const ALIGN = ['start', 'end', 'center', 'stretch', 'center-safe', 'end-safe']
const DISTRIBUTE = [...ALIGN, 'between', 'around', 'evenly', 'baseline']
const ALIGN_BASELINE = [...ALIGN, { baseline: ['', 'last'] }]
const NUMBER = [is.isNumber, ...ANY]
const FLEX_FACTOR = ['', ...NUMBER]
const TRANSLATE = [is.isFraction, 'full', ...SPACING]

const SIDES = ['x', 'y', 't', 'r', 'b', 'l'] as const
const INSET_SIDES = ['inset-x', 'inset-y', 'top', 'right', 'bottom', 'left']

/** Kelompok yang namanya sama dengan awalan kelasnya. */
const named = (names: readonly string[], scale: Scale) =>
  Object.fromEntries(names.map((name) => [name, [{ [name]: scale }]]))

/** `p` → `p`, `px`, …, `pl`. */
const spaced = (name: string, scale: Scale) =>
  named([name, ...SIDES.map((side) => name + side)], scale)

/** Yang digantikan oleh setiap kelompok itu: `p` menggantikan semuanya, `px` hanya `pr` dan `pl`. */
const sides = (name: string, prefix = name) => ({
  [name]: SIDES.map((side) => prefix + side),
  [`${prefix}x`]: [`${prefix}r`, `${prefix}l`],
  [`${prefix}y`]: [`${prefix}t`, `${prefix}b`],
})

const classGroups = {
  ...named(['aspect'], ['auto', 'square', is.isFraction, ...ANY, 'video']),
  container: ['container'],
  'container-type': [{ '@container': ['', 'normal', 'size', ...ANY] }],
  'container-named': [is.isNamedContainerQuery],
  display: [
    ...['block', 'inline-block', 'inline', 'flex', 'inline-flex', 'table', 'inline-table'],
    ...['table-caption', 'table-cell', 'table-column', 'table-column-group', 'table-footer-group'],
    ...['table-header-group', 'table-row-group', 'table-row', 'flow-root', 'grid', 'inline-grid'],
    ...['contents', 'list-item', 'hidden'],
  ],
  sr: ['sr-only'],
  'not-sr': ['not-sr-only'],
  'object-fit': [{ object: ['contain', 'cover', 'fill', 'none', 'scale-down'] }],
  ...named(['overflow', 'overflow-x', 'overflow-y'], OVERFLOW),
  ...named(['overscroll', 'overscroll-x', 'overscroll-y'], ['auto', 'contain', 'none']),
  position: ['static', 'fixed', 'absolute', 'relative', 'sticky'],
  ...named(['inset', ...INSET_SIDES], INSET),
  visibility: ['visible', 'invisible', 'collapse'],
  ...named(['z'], LINE),

  'flex-direction': [{ flex: ['row', 'row-reverse', 'col', 'col-reverse'] }],
  'flex-wrap': [{ flex: ['nowrap', 'wrap', 'wrap-reverse'] }],
  ...named(['flex'], [is.isNumber, is.isFraction, 'auto', 'initial', 'none', ...ANY]),
  ...named(['grow', 'shrink'], FLEX_FACTOR),
  ...named(['grid-cols', 'grid-rows'], TRACKS),
  ...named(['col-start', 'row-start'], LINE),
  'row-start-end': [{ row: ['auto', { span: ['full', is.isInteger, ...ANY] }, is.isInteger, ...ANY] }],
  ...named(['grid-flow'], ['row', 'col', 'dense', 'row-dense', 'col-dense']),
  ...named(['auto-cols', 'auto-rows'], AUTO_TRACKS),
  ...named(['gap', 'gap-x', 'gap-y'], SPACING),
  'justify-content': [{ justify: [...DISTRIBUTE, 'normal'] }],
  ...named(['justify-items'], [...ALIGN, 'normal']),
  ...named(['justify-self'], ['auto', ...ALIGN]),
  'align-content': [{ content: ['normal', ...DISTRIBUTE] }],
  'align-items': [{ items: ALIGN_BASELINE }],
  'align-self': [{ self: ['auto', ...ALIGN_BASELINE] }],
  ...named(['place-content'], DISTRIBUTE),
  ...named(['place-items'], [...ALIGN, 'baseline']),

  ...spaced('p', SPACING),
  ...spaced('m', MARGIN),
  ...named(['space-y'], SPACING),

  ...named(['size'], SIZE),
  ...named(['w'], WIDTH),
  ...named(['min-w'], [...WIDTH, 'none']),
  ...named(['max-w'], [...WIDTH, 'none', 'prose', { screen: [is.isTshirtSize] }]),
  ...named(['h'], HEIGHT),
  ...named(['min-h', 'max-h'], [...HEIGHT, 'none']),

  'font-size': [{ text: ['base', is.isTshirtSize, ...LENGTH] }],
  'font-weight': [
    {
      font: [
        ...['thin', 'extralight', 'light', 'normal', 'medium', 'semibold', 'bold', 'extrabold'],
        ...['black', is.isArbitraryVariableWeight, is.isArbitraryWeight],
      ],
    },
  ],
  'font-family': [
    { font: [is.isArbitraryVariableFamilyName, is.isArbitraryFamilyName, is.isAnyNonArbitrary] },
  ],
  'fvn-spacing': ['proportional-nums', 'tabular-nums'],
  ...named(['tracking'], ['tighter', 'tight', 'normal', 'wide', 'wider', 'widest', ...ANY]),
  ...named(['line-clamp'], [is.isNumber, 'none', ...ANY]),
  ...named(['leading'], ['none', 'tight', 'snug', 'normal', 'relaxed', 'loose', ...SPACING]),
  'list-style-type': [{ list: ['disc', 'decimal', 'none', ...ANY] }],
  'text-alignment': [{ text: ['left', 'center', 'right', 'justify', 'start', 'end'] }],
  'text-color': [{ text: COLOR }],
  'text-decoration': ['underline', 'overline', 'line-through', 'no-underline'],
  'text-decoration-thickness': [
    { decoration: [is.isNumber, 'from-font', 'auto', is.isArbitraryVariablePosition, ...LENGTH] },
  ],
  'text-decoration-color': [{ decoration: COLOR }],
  ...named(['underline-offset'], [is.isNumber, 'auto', ...ANY]),
  truncate: ['truncate'],
  'text-wrap': [{ text: ['wrap', 'nowrap', 'balance', 'pretty'] }],
  'vertical-align': [
    {
      align: [
        ...['baseline', 'top', 'middle', 'bottom', 'text-top', 'text-bottom', 'sub', 'super'],
        ...ANY,
      ],
    },
  ],
  ...named(['whitespace'], ['normal', 'nowrap', 'pre', 'pre-line', 'pre-wrap', 'break-spaces']),
  ...named(['break'], ['normal', 'words', 'all', 'keep']),
  ...named(['wrap'], ['break-word', 'anywhere', 'normal']),
  ...named(['content'], ['none', ...ANY]),

  'bg-image': [
    {
      bg: [
        'none',
        {
          linear: [{ to: ['t', 'tr', 'r', 'br', 'b', 'bl', 'l', 'tl'] }, is.isInteger, ...ANY],
          radial: ['', ...ANY],
          conic: ['', is.isInteger, ...ANY],
        },
        is.isArbitraryVariableImage,
        is.isArbitraryImage,
      ],
    },
  ],
  'bg-color': [{ bg: COLOR }],

  ...named(['rounded', 'rounded-t', 'rounded-r', 'rounded-b', 'rounded-l'], RADIUS),
  'border-w': [{ border: LINE_WIDTH }],
  ...Object.fromEntries(
    SIDES.map((side) => [`border-w-${side}`, [{ [`border-${side}`]: LINE_WIDTH }]]),
  ),
  ...named(['divide-y'], LINE_WIDTH),
  'border-style': [{ border: [...LINE_STYLE, 'hidden', 'none'] }],
  'border-color': [{ border: COLOR }],
  'outline-style': [{ outline: [...LINE_STYLE, 'none', 'hidden'] }],
  ...named(['outline-offset'], NUMBER),
  'outline-w': [{ outline: LINE_WIDTH }],
  'outline-color': [{ outline: COLOR }],

  ...named(
    ['shadow'],
    ['', 'inner', 'none', is.isTshirtSize, is.isArbitraryVariableShadow, is.isArbitraryShadow],
  ),
  'shadow-color': [{ shadow: COLOR }],
  'ring-w': [{ ring: LINE_WIDTH }],
  'ring-w-inset': ['ring-inset'],
  'ring-color': [{ ring: COLOR }],
  'ring-offset-w': [{ 'ring-offset': [is.isNumber, is.isArbitraryLength] }],
  'ring-offset-color': [{ 'ring-offset': COLOR }],
  ...named(['opacity'], NUMBER),
  ...named(['filter'], ['', 'none', ...ANY]),
  ...named(['blur', 'backdrop-blur'], BLUR),
  ...named(['sepia'], FLEX_FACTOR),
  ...named(['caption'], ['top', 'bottom']),

  ...named(
    ['transition'],
    ['', 'all', 'colors', 'opacity', 'shadow', 'transform', 'none', ...ANY],
  ),
  ...named(['duration'], [...NUMBER, 'initial']),
  ...named(['ease'], ['linear', 'initial', 'in', 'out', 'in-out', ...ANY]),
  ...named(['delay'], NUMBER),
  ...named(['animate'], ['none', 'spin', 'ping', 'pulse', 'bounce', ...ANY]),
  ...named(['rotate'], ['none', ...NUMBER]),
  ...named(['transform'], [...ANY, '', 'none', 'gpu', 'cpu']),
  'transform-origin': [
    {
      origin: [
        ...['center', 'top', 'bottom', 'left', 'right', 'top-left', 'left-top', 'top-right'],
        ...['right-top', 'bottom-right', 'right-bottom', 'bottom-left', 'left-bottom'],
        ...ANY,
      ],
    },
  ],
  ...named(['translate-x', 'translate-y'], TRANSLATE),

  ...named(['accent'], COLOR),
  ...named(['appearance'], ['none', 'auto']),
  // Semua nama kursor diterima; aslinya mendaftar satu per satu.
  ...named(['cursor'], COLOR),
  ...named(['field-sizing'], ['fixed', 'content']),
  ...named(['pointer-events'], ['auto', 'none']),
  ...named(['resize'], ['none', '', 'y', 'x']),
  'scroll-behavior': [{ scroll: ['auto', 'smooth'] }],
  ...named(['scroll-my', 'scroll-mt', 'scroll-mb'], SPACING),
  ...named(['scroll-px', 'scroll-pr', 'scroll-pl'], SPACING),
  'snap-align': [{ snap: ['start', 'end', 'center', 'align-none'] }],
  'snap-stop': [{ snap: ['normal', 'always'] }],
  'snap-type': [{ snap: ['none', 'x', 'y', 'both'] }],
  'snap-strictness': [{ snap: ['mandatory', 'proximity'] }],
  ...named(['touch'], ['auto', 'none', 'manipulation']),
  ...named(['select'], ['none', 'text', 'all', 'auto']),
  ...named(['fill', 'stroke'], COLOR),
}

const PADDING = sides('p')
const MARGINS = sides('m')

export const classGroupConfig = () =>
  ({
    cacheSize: 500,
    theme: {},
    classGroups,
    conflictingClassGroups: {
      'container-named': ['container-type'],
      overflow: ['overflow-x', 'overflow-y'],
      overscroll: ['overscroll-x', 'overscroll-y'],
      inset: INSET_SIDES,
      'inset-x': ['right', 'left'],
      'inset-y': ['top', 'bottom'],
      flex: ['grow', 'shrink'],
      gap: ['gap-x', 'gap-y'],
      'place-content': ['align-content', 'justify-content'],
      'place-items': ['align-items', 'justify-items'],
      ...PADDING,
      ...MARGINS,
      size: ['w', 'h'],
      'font-size': ['leading'],
      'line-clamp': ['display', 'overflow'],
      truncate: ['overflow', 'overflow-x', 'overflow-y', 'whitespace'],
      sr: [
        ...['not-sr', 'position', 'size', 'w', 'h', 'p', 'm', ...PADDING.p, ...MARGINS.m],
        ...['overflow', 'overflow-x', 'overflow-y', 'whitespace'],
      ],
      'not-sr': ['sr'],
      rounded: ['rounded-t', 'rounded-r', 'rounded-b', 'rounded-l'],
      ...sides('border-w', 'border-w-'),
      'scroll-my': ['scroll-mt', 'scroll-mb'],
      'scroll-px': ['scroll-pr', 'scroll-pl'],
    },
    conflictingClassGroupModifiers: { 'font-size': ['leading'] },
    postfixLookupClassGroups: ['container-type'],
    orderSensitiveModifiers: [
      ...['*', '**', 'after', 'backdrop', 'before', 'details-content', 'file', 'first-letter'],
      ...['first-line', 'marker', 'placeholder', 'selection'],
    ],
  }) as unknown as Config<string, string>
