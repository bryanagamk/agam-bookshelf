import { expect, it } from 'vitest'
import { ApiError } from '@/api/errors'
import { shouldRetry } from './query-client'

const error = (status: number) => new ApiError({ status, code: 'unknown_error', message: '' })

it('retries only transient failures, at most twice', () => {
  expect(shouldRetry(0, error(0))).toBe(true)
  expect(shouldRetry(1, error(503))).toBe(true)
  expect(shouldRetry(2, error(503))).toBe(false)
  expect(shouldRetry(0, error(401))).toBe(false)
  expect(shouldRetry(0, error(429))).toBe(false)
  expect(shouldRetry(0, new TypeError('bug'))).toBe(false)
})
