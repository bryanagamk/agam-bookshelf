import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/errors'
import { deliverQueued } from './deliver'
import { ProgressSync, SURE_FOR } from './progressSync'
import { progressQueue, timeOf, type Position, type Progress } from './queue'
import { ANSWER_TIMEOUT } from './send'

/*
 * One book on two devices with two tabs each, and a server that is slow, fails, loses its answers,
 * gives none until the app stops waiting, or cannot be reached, in a random order that is the same every time. After every step:
 *
 * 1. What another device wrote and this one never showed is not replaced.
 * 2. What this device wrote moves no reader, and no newer position of the user is thrown away.
 * 3. Once the server is well, the last position arrives and nothing is left waiting.
 * 4. With a server that is well all the time, nobody notices any of this.
 */
const SEEDS = 60
const STEPS = 40
const BOOK = 7
const START = Date.parse('2026-01-05T10:00:00Z')
const PAGES = 9

const iso = (ms: number) => new Date(ms).toISOString()
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const never = () => new Promise<never>(() => {})

function dice(seed: number) {
  let state = seed
  return (sides: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return (state >>> 8) % sides
  }
}

type Weather = 'well' | 'slow' | 'failing' | 'losing' | 'stuck' | 'away'

interface Write {
  device: number
  page: number
  time: number
}

class World {
  readonly log: string[] = []
  readonly writes: Write[] = []
  readonly devices = [new Device(this, 1), new Device(this, 2)]
  /** Replaced between the answer and the write: only the server could prevent that. */
  races = 0

  constructor(readonly roll: (sides: number) => number) {}

  /** The first thing that went wrong. */
  failure = ''

  fail(rule: number, text: string): void {
    const known = this.devices.map(({ id, queue }) => {
      return `device ${id}: ${JSON.stringify([queue.get(BOOK), queue.known(BOOK)])}`
    })
    this.failure ||= [`rule ${rule}: ${text}`, ...this.log, ...known].join('\n')
  }

  note(text: string): void {
    this.log.push(`${((Date.now() - START) / 1000).toFixed(1)} ${text}`)
  }

  state(): Progress {
    const last = this.writes.at(-1)
    const { page, time } = last ?? { page: 1, time: 0 }
    return {
      book_id: BOOK,
      page,
      percentage: last ? page : 0,
      status: last ? 'reading' : 'unread',
      client_updated_at: last ? iso(time) : null,
      updated_at: null,
    }
  }

  /** `known`: how many writes the tab knew of when it sent this; -Infinity when it was unsure. */
  write(device: Device, { page, ...position }: Position, known: number): void {
    const old = this.writes.at(-1)
    let time = timeOf(position)
    if (time > Date.now() + 60_000) time = Math.floor(Date.now() / 1000) * 1000
    if (time <= (old?.time ?? 0)) return
    // Page 1 is where every device starts.
    const isStart = old?.page === 1 && device.isNew
    // Or this device went to the same page itself, since then.
    const isSame = device.went.some((own) => own.page === old?.page && own.time >= old.time)
    const isKnown = !old || device.shown.has(old.time) || isStart || isSame
    if (old && old.device !== device.id && old.page !== page && !isKnown) {
      if (this.writes.length <= known || known === -Infinity)
        this.fail(1, `device ${device.id} writes ${page} over ${old.page}`)
      this.races++
    }
    this.writes.push({ device: device.id, page, time })
    this.note(`server: ${page} of device ${device.id}`)
  }
}

class Device {
  readonly queue
  readonly tabs = [new Tab(this, 'a'), new Tab(this, 'b')]
  weather: Weather = 'well'
  /** Where the user turned to here. */
  readonly went: { page: number; time: number }[] = []
  /** Opened here without knowing of any position. */
  isNew = false
  /** Times of what was shown here of other devices. */
  readonly shown = new Set<number>()
  /** Where the user went last, unless another device was followed since. */
  last: { page: number; time: number; tab: Tab } | null = null
  /** What the server answered last to this device, as with a book that is saved offline. */
  kept: Progress | null = null

  constructor(
    readonly world: World,
    readonly id: number,
  ) {
    this.queue = progressQueue(id)
  }

  check(): void {
    const { last, world } = this
    if (!last) return
    // Two devices at the same page.
    const isThere =
      world.state().page === last.page || this.queue.known(BOOK).newest.page === last.page
    if (isThere && this.queue.books().length === 0) {
      this.last = null
      return
    }
    const isKept =
      this.queue.get(BOOK)?.client_updated_at === iso(last.time) ||
      this.queue.known(BOOK).left?.page === last.page ||
      world.writes.some(({ page, time }) => page === last.page && time >= last.time)
    if (!isKept) world.fail(2, `device ${this.id} has lost ${last.page}`)
  }

  settled(): void {
    const { last, world } = this
    if (this.queue.books().length > 0) world.fail(3, `device ${this.id} keeps waiting`)
    const now = world.writes.at(-1)
    if (this.queue.known(BOOK).left?.page === last?.page) return
    if (last && now?.device === this.id && now.page !== last.page)
      world.fail(3, `the server has ${now.page}, device ${this.id} went to ${last.page}`)
  }
}

class Tab {
  sync: ProgressSync | null = null
  isOpening = false
  page = 0
  moves = 0
  #life = { isOver: false }
  /** The last answer: when it was asked for, and how many writes the server had then. */
  #heard = { askedAt: -Infinity, at: -Infinity, answeredAt: -Infinity }

  constructor(
    readonly device: Device,
    readonly name: string,
  ) {}

  get #world() {
    return this.device.world
  }

  note(text: string): void {
    this.#world.note(`${this.device.id}${this.name} ${text}`)
  }

  /** A request, for as long as the tab lives. What is on its way arrives also without it. */
  async #request(life: { isOver: boolean }, position?: Position): Promise<Progress> {
    if (life.isOver) return never()
    const { device } = this
    const { roll } = this.#world
    const { weather } = device
    const askedAt = Date.now()
    const { askedAt: before, at, answeredAt } = this.#heard
    const isSure = askedAt - before < SURE_FOR || answeredAt === askedAt
    const way = () => wait(weather === 'well' ? 20 : roll(3) === 0 ? 30 : roll(6000))
    const broken = (status: number) => {
      if (life.isOver) return never()
      throw new ApiError({ status, code: 'network_error', message: `${weather}` })
    }
    const name = position ? `PUT ${position.page}` : 'GET'
    this.note(`${name} (${weather})`)
    if (weather === 'away') return broken(0)
    if (weather === 'stuck') {
      // It may arrive all the same, also long after the app has given it up.
      const known = isSure ? at : -Infinity
      if (position && roll(3) > 0)
        void wait(roll(2 * ANSWER_TIMEOUT)).then(() => this.#world.write(device, position, known))
      await wait(ANSWER_TIMEOUT)
      return broken(0)
    }
    await way()
    if (weather === 'failing' && roll(4) > 0) return broken(502)
    if (position) this.#world.write(device, position, isSure ? at : -Infinity)
    const state = this.#world.state()
    const processedAt = this.#world.writes.length
    await way()
    if (weather === 'losing' && roll(3) > 0) return broken(0)
    if (life.isOver) return never()
    this.note(`${name}: ${state.page}`)
    const isLater = askedAt >= this.#heard.askedAt
    this.#heard = isLater
      ? { askedAt, at: processedAt, answeredAt: Date.now() }
      : { ...this.#heard, answeredAt: Date.now() }
    if (timeOf(state) >= timeOf(device.kept)) device.kept = state
    if (state.page === this.page) this.#show(state)
    return state
  }

  #show(state: Progress): void {
    const from = this.#world.writes.find(({ time }) => time === timeOf(state))
    if (from && from.device !== this.device.id) this.device.shown.add(from.time)
  }

  /** Of a tab that is gone, nothing goes on. */
  #app() {
    const life = this.#life
    const { queue } = this.device
    const load = () => this.#request(life)
    const save = (position: Position) => this.#request(life, position)
    const mine = {
      ...queue,
      put: (...args: Parameters<typeof queue.put>) => void (life.isOver || queue.put(...args)),
      remove: (...args: Parameters<typeof queue.remove>) => void (life.isOver || queue.remove(...args)),
      setKnown: (...args: Parameters<typeof queue.setKnown>) =>
        void (life.isOver || queue.setKnown(...args)),
    }
    return { bookId: BOOK, queue: mine, load, save }
  }

  /** What the app does by itself for books that are not open here. */
  sendQueued = () => deliverQueued(this.#app())

  /** Like `useOpening`, for a book that is on the device. */
  async open(): Promise<void> {
    const life = this.#life
    const { device } = this
    this.note('opens')
    this.isOpening = true
    const app = this.#app()
    const askedAt = Date.now()
    const answer = (async () => (await deliverQueued(app)) ?? (await app.load()))()
    const inTime = await Promise.race([answer.catch(() => null), wait(4000).then(() => null)])
    if (life.isOver) return
    const queued = device.queue.get(BOOK)
    let initial = inTime ?? device.kept
    if (!inTime && queued && timeOf(queued) > timeOf(initial))
      initial = { ...this.#world.state(), status: 'reading', ...queued }
    initial ??= { ...this.#world.state(), page: 1, status: 'unread', client_updated_at: null }
    this.page = initial.page
    // With the way back there, see `ReaderPage`.
    if (device.last?.page === device.queue.known(BOOK).left?.page) device.last = null
    this.#show(initial)
    this.note(`opened at ${initial.page}${inTime ? '' : ', the server has not answered'}`)
    const sync = new ProgressSync({
      ...app,
      initial,
      askedAt,
      late: inTime ? undefined : answer,
      isSameUser: async () => true,
      beacon: (position) => {
        this.note(`beacon ${position.page}`)
        if (device.weather === 'away') return
        const isSure = Date.now() - this.#heard.askedAt < SURE_FOR
        const known = isSure ? this.#heard.at : -Infinity
        void wait(30).then(() => this.#world.write(device, position, known))
      },
      onElsewhere: (page) => this.#move(page),
    })
    this.sync = sync
    this.isOpening = false
    const isNew = !initial.client_updated_at
    if (isNew) device.isNew = true
    sync.open(initial.page, 100)
    if (isNew) this.#went()
    sync.retry()
    void sync.opened().then((page) => this.#move(page))
  }

  #went(): void {
    const queued = this.device.queue.get(BOOK)!
    this.device.last = { page: this.page, time: timeOf(queued), tab: this }
    this.device.went.push(this.device.last)
  }

  #move(page: number | null): void {
    if (page === null || this.#life.isOver || !this.sync) return
    const { device } = this
    const { newest } = device.queue.known(BOOK)
    const from = this.#world.writes.find(({ time }) => time === newest.time)
    this.note(`goes to ${page}`)
    if (from?.page !== page || from.device === device.id)
      this.#world.fail(2, `device ${device.id} is moved to ${page}, which it wrote itself`)
    this.moves++
    // Said to the user, with the way back there.
    if (device.last?.tab === this || device.last?.page === this.page) device.last = null
    this.page = page
    device.shown.add(newest.time)
    this.sync.record(page, 100)
  }

  turn(page: number): void {
    if (!this.sync || page === this.page) return
    this.note(`turns to ${page}`)
    this.page = page
    this.sync.record(page, 100)
    this.#went()
  }

  hide(): void {
    this.note('hidden')
    this.sync?.handOver()
  }

  show(): void {
    this.note('shown')
    void this.sync?.resume().then((page) => this.#move(page))
  }

  /** Back to the catalog. */
  leave(): void {
    this.note('leaves the reader')
    void this.sync?.stop()
    this.sync = null
    this.page = 0
  }

  /** Closed or loaded again, with or without the chance to say goodbye. */
  end(isKilled: boolean): void {
    this.note(isKilled ? 'killed' : 'closed')
    if (!isKilled) this.sync?.handOver()
    this.#life.isOver = true
    this.#life = { isOver: false }
    this.isOpening = false
    this.#heard = { askedAt: -Infinity, at: -Infinity, answeredAt: -Infinity }
    this.sync = null
    this.page = 0
  }
}

async function run(seed: number, weathers: Weather[]): Promise<World> {
  localStorage.clear()
  vi.setSystemTime(START)
  const roll = dice(seed)
  const world = new World(roll)
  const check = () => {
    world.devices.forEach((device) => device.check())
    if (world.failure) throw new Error(world.failure)
  }
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 500) {
      await vi.advanceTimersByTimeAsync(Math.min(left, 500))
      check()
    }
  }
  for (let step = 0; step < STEPS; step++) {
    const device = world.devices[roll(2)]
    const tab = device.tabs[roll(3) === 0 ? 1 : 0]
    const action = roll(16)
    if (tab.isOpening && action < 10) world.note('waits')
    else if (!tab.sync && action < 9) void tab.open()
    else if (action < 7) tab.turn(1 + roll(PAGES))
    else if (action === 7) tab.hide()
    else if (action === 8) tab.show()
    else if (action === 9) tab.leave()
    else if (action === 10) tab.end(false)
    else if (action === 11) tab.end(true)
    else if (action === 12) void tab.sendQueued().catch(() => {})
    else device.weather = weathers[roll(weathers.length)]
    check()
    await pass([0, 200, 1000, 3000, 7000, 20_000][roll(6)])
  }
  world.note('the server is well')
  for (const device of world.devices) device.weather = 'well'
  for (let round = 0; round < 3; round++) {
    for (const { tabs } of world.devices) {
      const reader = tabs.find(({ sync }) => sync)
      if (!reader) void tabs[0].sendQueued().catch(() => {})
      for (const tab of tabs) if (tab.sync) tab.show()
    }
    await pass(40_000)
  }
  world.devices.forEach((device) => device.settled())
  check()
  return world
}

beforeEach(() => void vi.useFakeTimers({ now: START }))
afterEach(() => void vi.useRealTimers())

it('keeps the four rules in any order, whatever happens to the requests', async () => {
  let races = 0
  for (let seed = 1; seed <= SEEDS; seed++) {
    // Nothing of the last one goes on in this one.
    vi.clearAllTimers()
    const world = await run(seed, ['well', 'slow', 'failing', 'losing', 'stuck', 'away']).catch((error) => {
      throw new Error(`seed ${seed}, ${(error as Error).message}`)
    })
    races += world.races
  }
  expect(races).toBeLessThan(SEEDS / 2)
})

it('is not noticed with a server that is well: the next device goes on where the last one was', async () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    vi.clearAllTimers()
    localStorage.clear()
    vi.setSystemTime(START)
    const roll = dice(seed)
    const world = new World(roll)
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    let page = 1
    for (let visit = 0; visit < 12; visit++) {
      const tab = world.devices[roll(2)].tabs[0]
      if (tab.sync) tab.show()
      else void tab.open()
      await pass(200)
      expect(tab.page, world.log.join('\n')).toBe(page)
      const moves = tab.moves
      for (let turns = roll(8); turns > 0; turns--) {
        page = 1 + ((page + roll(PAGES - 1)) % PAGES)
        tab.turn(page)
        await pass([200, 1000, 4000, 60_000][roll(4)])
      }
      expect(tab.moves).toBe(moves)
      // To the other device, back to the catalog, or closed.
      const way = roll(3)
      if (way === 0) tab.hide()
      else if (way === 1) tab.leave()
      else tab.end(false)
      await pass(200)
      expect(world.state().page, world.log.join('\n')).toBe(page)
      await pass([1000, 60_000][roll(2)])
    }
    expect(world.failure).toBe('')
    expect(world.races).toBe(0)
  }
})
