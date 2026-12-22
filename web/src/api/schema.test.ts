import { describe, expectTypeOf, it } from 'vitest'
import type { components } from './schema'

type S = components['schemas']

// Type-level guarantees on the generated schema (checked by `pnpm typecheck`, which includes
// test files, and by vitest at runtime as no-ops).
describe('generated schema types', () => {
  it('keeps request fields with spec defaults optional (--default-non-nullable=false)', () => {
    expectTypeOf({ book_id: 1, highlight_id: 10, body: 'Bandingkan dengan bab 5.' }).toExtend<
      S['NoteCreate']
    >()
    expectTypeOf({
      book_id: 1,
      page: 45,
      quote: 'Ketergantungan kode sumber…',
      rects: [[0.1, 0.52, 0.78, 0.018]],
    }).toExtend<S['HighlightCreate']>()
    expectTypeOf({ email: 'dewi@example.com', password: 'sementara-dewi-789' }).toExtend<
      S['UserCreate']
    >()
    expectTypeOf({ name: 'Bacaan liburan' }).toExtend<S['ShelfCreate']>()
  })

  it('models ProgressUpdate as a real union', () => {
    expectTypeOf<S['ProgressUpdate']>().not.toBeUnknown()
    expectTypeOf(42).not.toExtend<S['ProgressUpdate']>()
    expectTypeOf({
      status: 'finished' as const,
      client_updated_at: '2026-12-22T10:01:00Z',
    }).toExtend<S['ProgressUpdate']>()
    expectTypeOf({
      page: 121,
      percentage: 28.01,
      client_updated_at: '2026-12-22T10:00:00Z',
    }).toExtend<S['ProgressUpdate']>()
    expectTypeOf({ page: 121, client_updated_at: '2026-12-22T10:00:00Z' }).not.toExtend<
      S['ProgressUpdate']
    >()
  })
})
