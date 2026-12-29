// Chromium without a debugger on its service workers.
//
// Playwright attaches one to every worker, and Chromium then replaces a worker in another way: it does
// not end one that has nothing to do, so the new one can wait forever (without a debugger: half a
// minute at most, or until the app is opened again), or it ends the old one in the middle of a request.
// What happens to people when a worker is replaced can therefore only be seen in a browser like this.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { Service } from '../harness/service.ts'

interface Message {
  id?: number
  sessionId?: string
  method?: string
  params?: { exceptionDetails?: ExceptionDetails }
  result?: unknown
  error?: { message: string }
}
interface ExceptionDetails {
  text: string
  exception?: { description?: string }
}
const textOf = ({ text, exception }: ExceptionDetails) => exception?.description ?? text

type Send = <T>(method: string, params?: object) => Promise<T>

export class PlainBrowser {
  private readonly process: Service
  private readonly socket: WebSocket
  private readonly problems: string[]
  private readonly waiting = new Map<number, (message: Message) => void>()
  private last = 0

  private constructor(process: Service, socket: WebSocket, problems: string[]) {
    this.process = process
    this.socket = socket
    this.problems = problems
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as Message
      if (message.id) this.waiting.get(message.id)?.(message)
      else if (message.method === 'Runtime.exceptionThrown')
        this.problems.push(`uncaught error: ${textOf(message.params!.exceptionDetails!)}`)
    }
  }

  /** The same Chromium as `browser`. `folder` is for its log and, unless given, its profile. */
  static async start(
    browser: Browser,
    folder: string,
    problems: string[],
    profile = join(folder, 'profile'),
  ): Promise<PlainBrowser> {
    const session = await browser.newBrowserCDPSession()
    const { commandLine } = await session.send('SystemInfo.getInfo')
    await session.detach()
    const [binary] = commandLine.split(' --')
    const log = join(folder, 'plain-browser.log')
    const process = new Service(
      'Chromium',
      binary,
      [
        ...['--headless', '--no-sandbox', '--no-first-run', '--disable-dev-shm-usage'],
        // Like Playwright, so that it can read the cookies of a profile that Playwright made.
        ...['--password-store=basic', '--use-mock-keychain'],
        ...['--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
      ],
      {},
      log,
    )
    try {
      const end = Date.now() + 30_000
      let address: string | undefined
      while (!(address = /DevTools listening on (ws:\S+)/.exec(readFileSync(log, 'utf8'))?.[1])) {
        if (Date.now() > end) throw new Error(`Chromium did not start: ${readFileSync(log, 'utf8')}`)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      const socket = new WebSocket(address)
      await new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve()
        socket.onerror = () => reject(new Error(`no connection to ${address}`))
      })
      return new PlainBrowser(process, socket, problems)
    } catch (error) {
      await process.stop().catch(() => {})
      throw error
    }
  }

  private send<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = ++this.last
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, ({ result, error }) => {
        this.waiting.delete(id)
        if (error) reject(new Error(`${method}: ${error.message}`))
        else resolve(result as T)
      })
      this.socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  }

  /** Signs in the user of `api`. */
  async signIn(api: APIRequestContext): Promise<void> {
    const { cookies } = await api.storageState()
    await this.send('Storage.setCookies', { cookies })
  }

  /** A new tab. `before` runs in each of its pages, before anything of the page itself. */
  async open(
    url: string,
    viewport?: { width: number; height: number } | null,
    before?: () => void,
  ): Promise<PlainPage> {
    const { targetId } = await this.send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
    })
    const { sessionId } = await this.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    })
    const send: Send = (method, params) => this.send(method, params, sessionId)
    await send('Runtime.enable')
    await send('Network.enable')
    if (before) {
      await send('Page.enable')
      await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${String(before)})()` })
    }
    if (viewport)
      await send('Emulation.setDeviceMetricsOverride', {
        ...viewport,
        deviceScaleFactor: 1,
        mobile: false,
      })
    const page = new PlainPage(send, () => this.send('Target.closeTarget', { targetId }))
    await page.goto(url)
    return page
  }

  async close(): Promise<void> {
    this.socket.close()
    await this.process.stop()
  }
}

export class PlainPage {
  private readonly send: Send
  readonly close: () => Promise<unknown>

  constructor(send: Send, close: () => Promise<unknown>) {
    this.send = send
    this.close = close
  }

  async goto(url: string): Promise<void> {
    const { errorText } = await this.send<{ errorText?: string }>('Page.navigate', { url })
    if (errorText) throw new Error(`${errorText} at ${url}`)
  }

  /** Like that of Playwright. */
  evaluate = (async (use: unknown, argument?: unknown) => {
    const { result, exceptionDetails } = await this.send<{
      result: { value: unknown }
      exceptionDetails?: ExceptionDetails
    }>('Runtime.evaluate', {
      expression: `(${String(use)})(${JSON.stringify(argument)})`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (exceptionDetails) throw new Error(textOf(exceptionDetails))
    return result.value
  }) as Page['evaluate']

  /** From now on this page counts as used, like every page that Playwright looks at. */
  touch = () => this.send('Runtime.evaluate', { expression: '0', userGesture: true })

  /** Only this page: a service worker still reaches its server. */
  setOffline = () =>
    this.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    })

  /** Requests to these addresses fail; `*` stands for anything. */
  block = (urls: string[]) => this.send('Network.setBlockedURLs', { urls })
}
