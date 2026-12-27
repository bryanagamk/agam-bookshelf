import { onlineManager } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ApiError, networkError } from '@/api/errors'
import { LoadFailed } from './LoadFailed'

afterEach(() => onlineManager.setOnline(true))

const show = (error: unknown) =>
  render(<LoadFailed title="Rak gagal dimuat" error={error} isFetching={false} onRetry={() => {}} />)
const retry = () => screen.queryByRole('button', { name: 'Coba lagi' })

it('says that it needs the internet, without a button that cannot help', () => {
  onlineManager.setOnline(false)
  show(networkError())
  expect(screen.getByText('Butuh internet')).toBeTruthy()
  expect(retry()).toBeNull()
  act(() => onlineManager.setOnline(true))
  expect(screen.getByText('Rak gagal dimuat')).toBeTruthy()
  expect(retry()).toBeTruthy()
})

it('does not blame the internet for another error', () => {
  onlineManager.setOnline(false)
  show(new ApiError({ status: 500, code: 'internal_error', message: 'Server bermasalah.' }))
  expect(screen.getByText('Rak gagal dimuat')).toBeTruthy()
  expect(retry()).toBeTruthy()
})
