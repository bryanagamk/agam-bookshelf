import { crc32, deflateSync } from 'node:zlib'
import { expect, type Locator } from '@playwright/test'

/** A PNG in one colour. */
export function png(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from([r, g, b]))])
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8) // 8 bits per channel, RGB
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, sum])
  }
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Width divided by height, once the image is really there: a broken one has no size. */
export async function ratioOf(image: Locator): Promise<number> {
  const size = () => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])
  await expect.poll(async () => (await size())[0], 'the image is loaded').toBeGreaterThan(0)
  const [width, height] = await size()
  return width / height
}

/** Colour of the canvas of a page of the reader, `x` and `y` from 0 to 1. */
export function colorAt(sheet: Locator, x: number, y: number): Promise<number[]> {
  return sheet.locator('canvas').first().evaluate(
    (canvas: HTMLCanvasElement, [x, y]) => {
      const context = canvas.getContext('2d')!
      return [...context.getImageData(canvas.width * x, canvas.height * y, 1, 1).data.slice(0, 3)]
    },
    [x, y],
  )
}
