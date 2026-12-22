import { setupWorker } from 'msw/browser'
import { handlers } from './handlers'

/** Browser worker for `VITE_USE_MOCK=1` (wired into the app by AB-010). */
export const worker = setupWorker(...handlers)
