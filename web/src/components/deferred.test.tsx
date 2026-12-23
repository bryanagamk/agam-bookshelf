import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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

beforeEach(() => {
  load.mockReset()
  load.mockReturnValueOnce(
    new Promise((resolve) => {
      arrive = () => act(async () => resolve(Menu))
    }),
  )
})
afterEach(cleanup)

const button = () => screen.getByRole('button', { name: 'Buka', hidden: true })
const isLoaded = () => button().dataset.slot === 'dropdown-menu-trigger'

function open() {
  const Deferred = deferMenu(load)
  render(
    <>
      <Deferred>
        <button>Buka</button>
      </Deferred>
      <button>Lain</button>
    </>,
  )
  return userEvent.setup()
}

it('has the button at once and swaps it without opening anything', async () => {
  open()
  expect(button().getAttribute('aria-haspopup')).toBe('menu')
  await arrive()
  expect(isLoaded()).toBe(true)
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

it('keeps focus when the button is swapped', async () => {
  open()
  const before = button()
  before.focus()
  await arrive()
  expect(button()).not.toBe(before)
  expect(document.activeElement).toBe(button())
})

it('waits for the release when loading ends in the middle of a press', async () => {
  open()
  const before = button()
  fireEvent.pointerDown(before)
  await arrive()
  expect(button()).toBe(before)
  fireEvent.click(before)
  expect(screen.getByRole('menu')).toBeTruthy()
})

it('swaps after a press that never became a click', async () => {
  vi.useFakeTimers()
  try {
    open()
    fireEvent.pointerDown(button())
    await arrive()
    fireEvent.pointerUp(document.body)
    act(() => vi.advanceTimersByTime(1000))
    expect(isLoaded()).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it('says so when loading fails, and tries again on the next press', async () => {
  const error = vi.spyOn(toast, 'error').mockImplementation(() => '')
  load.mockReset()
  load.mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'))
  const user = open()
  await act(async () => {})
  expect(error).not.toHaveBeenCalled()
  await user.click(button())
  expect(error).toHaveBeenCalledWith(expect.stringMatching(/^Menu gagal dimuat\./))
  expect(button().getAttribute('aria-expanded')).toBe('false')
  load.mockResolvedValue(Menu)
  await user.click(button())
  expect(await screen.findByRole('menu')).toBeTruthy()
  error.mockRestore()
})
