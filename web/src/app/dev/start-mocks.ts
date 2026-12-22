import { http, HttpResponse } from 'msw'
import { worker } from '@/mocks/browser'
import { mockOperations } from '@/mocks/handlers.generated'

const ADMIN_KEY = 'agam.mock.admin'

/**
 * Menjalankan MSW (`VITE_USE_MOCK=1`). User mock bawaan adalah Budi (reader); buka
 * `/?mock_user=admin` sekali untuk menjadi admin di tab itu, `/?mock_user=budi` untuk kembali.
 */
export async function startMocks(): Promise<void> {
  const wanted = new URLSearchParams(location.search).get('mock_user')
  if (wanted) sessionStorage.setItem(ADMIN_KEY, wanted === 'admin' ? '1' : '')

  const getMe = mockOperations.find((op) => op.operationId === 'getMe')
  const admin = getMe?.responses.find((res) => res.status === 200)?.examples.admin
  worker.use(
    http.get('*/api/auth/me', () => {
      if (admin && sessionStorage.getItem(ADMIN_KEY)) return HttpResponse.json(admin)
    }),
    http.post('*/api/auth/logout', () => sessionStorage.removeItem(ADMIN_KEY)),
  )

  await worker.start({
    // Aset Vite memang tidak di-mock; panggilan API yang lolos berarti spec/mock belum lengkap.
    onUnhandledRequest(request, print) {
      if (new URL(request.url).pathname.startsWith('/api/')) print.error()
    },
  })
}
