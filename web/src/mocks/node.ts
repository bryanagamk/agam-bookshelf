import { setupServer } from 'msw/node'
import { handlers } from './handlers'

/** Node request interception for Vitest. */
export const server = setupServer(...handlers)
