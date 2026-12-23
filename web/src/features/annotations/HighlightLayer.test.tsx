import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { PageOverlayContext } from '@/features/reader'
import { HighlightLayer } from './HighlightLayer'

// `rotation` of the page, `--rotate` of its text: pdf.js adds the one to the other.
it.each([
  [0, 0, 'border-b-2'],
  [90, 0, 'border-l-2'],
  [180, 0, 'border-t-2'],
  [270, 0, 'border-r-2'],
  [90, -90, 'border-b-2'], // turned so that it reads normally
])('underlines below the letters: page %i°, text %i°', (rotation, turn, side) => {
  const textLayer = document.createElement('div')
  textLayer.innerHTML = `<span style="--rotate: ${turn}deg">teks</span>`
  const context = { pageNumber: 1, textLayerStatus: 'ready', textLayer, viewport: { rotation } }
  const { container } = render(
    <HighlightLayer
      context={context as unknown as PageOverlayContext}
      highlights={[
        {
          ...{ id: 1, page: 1, color: 'green', quote: 'teks', rects: [[0.1, 0.1, 0.3, 0.1]] },
          owner: { display_name: 'Budi' },
        },
      ]}
      onOpen={() => {}}
    />,
  )
  expect(container.querySelector('[data-underline]')!.className).toContain(side)
})
