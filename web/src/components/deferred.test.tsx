import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deferMenu } from './deferred'
import { toast } from './toast'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

interface MenuProps {
  children: ReactElement
  defaultOpen?: boolean
}

function Menu({ children, defaultOpen }: MenuProps) {
  return (
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Satu</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const load = vi.fn<() => Promise<typeof Menu>>()
let arrive: () => Promise<void>
let client: QueryClient

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  client = new QueryClient()
  load.mockReset()
  load.mockReturnValueOnce(
    new Promise((resolve) => {
      arrive = () =>
        act(async () => {
          resolve(Menu)
          await vi.advanceTimersByTimeAsync(300)
        })
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const button = () => screen.getByRole('button', { name: 'Buka', hidden: true })
const isLoaded = () => button().dataset.slot === 'dropdown-menu-trigger'

function open() {
  const Deferred = deferMenu(load)
  render(
    <QueryClientProvider client={client}>
      <Deferred>
        <button>Buka</button>
      </Deferred>
      <button>Lain</button>
    </QueryClientProvider>,
  )
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
}

it('has the button at once and never replaces it', async () => {
  open()
  const before = button()
  before.focus()
  expect(button().getAttribute('aria-haspopup')).toBe('menu')
  await arrive()
  expect(isLoaded()).toBe(true)
  expect(button()).toBe(before)
  expect(document.activeElement).toBe(before)
  expect(screen.queryByRole('menu')).toBeNull()
})

it.each([
  ['a click', (user: ReturnType<typeof userEvent.setup>) => user.click(button())],
  ['Enter', (user) => user.keyboard('{Enter}')],
  ['the down arrow', (user) => user.keyboard('{ArrowDown}')],
] as [string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>][])(
  'opens after loading when %s came first',
  async (_, press) => {
    const user = open()
    button().focus()
    await press(user)
    expect(screen.queryByRole('menu')).toBeNull()
    await arrive()
    expect(screen.getByRole('menuitem', { name: 'Satu' })).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(button())
  },
)

it('does not surprise someone who has moved on', async () => {
  const user = open()
  await user.click(button())
  await user.click(screen.getByRole('button', { name: 'Lain' }))
  await arrive()
  expect(isLoaded()).toBe(true)
  expect(screen.queryByRole('menu')).toBeNull()
})

it('opens and closes like any other menu once loaded', async () => {
  const user = open()
  await arrive()
  for (let round = 0; round < 2; round++) {
    await user.click(button())
    expect(screen.getByRole('menu').getAttribute('aria-labelledby')).toBe(button().id)
    expect(button().getAttribute('aria-expanded')).toBe('true')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button())
    expect(button().getAttribute('aria-expanded')).toBe('false')
  }
})

it('waits for the release when loading ends in the middle of a press', async () => {
  open()
  fireEvent.pointerDown(button())
  await arrive()
  expect(isLoaded()).toBe(false)
  fireEvent.click(button())
  expect(screen.getByRole('menu')).toBeTruthy()
})

it('is ready after a press that never became a click', async () => {
  open()
  fireEvent.pointerDown(button())
  await arrive()
  expect(isLoaded()).toBe(false)
  fireEvent.pointerUp(document.body)
  act(() => vi.advanceTimersByTime(1000))
  expect(isLoaded()).toBe(true)
  expect(screen.queryByRole('menu')).toBeNull()
})

it('says so when loading fails, and tries again on the next press', async () => {
  const error = vi.spyOn(toast, 'error').mockImplementation(() => '')
  load.mockReset()
  load.mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'))
  const user = open()
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(load).toHaveBeenCalled()
  expect(error).not.toHaveBeenCalled()
  await user.click(button())
  await waitFor(() =>
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/^Menu gagal dimuat\./)),
  )
  await waitFor(() => expect(button().getAttribute('aria-expanded')).toBe('false'))
  load.mockResolvedValue(Menu)
  await user.click(button())
  expect(await screen.findByRole('menu')).toBeTruthy()
  error.mockRestore()
})

it('lets the content of the page load first, unless the button is about to be used', async () => {
  let answer = () => {}
  void client.fetchQuery({
    queryKey: ['isi'],
    queryFn: () => new Promise<null>((resolve) => (answer = () => resolve(null))),
  })
  const user = open()
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(load).not.toHaveBeenCalled()
  answer()
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(load).toHaveBeenCalledTimes(1)
  cleanup()

  load.mockClear()
  load.mockResolvedValue(Menu)
  open()
  await user.hover(button())
  expect(load).toHaveBeenCalledTimes(1)
})
