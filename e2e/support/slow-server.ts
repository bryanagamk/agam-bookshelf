// Stands in front of a server, and answers as slowly as the test wants.
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export class SlowServer {
  readonly app: string
  /** Until an answer is passed on. `Infinity`: never, and the connection stays open. */
  delay = 0
  private readonly server: Server

  private constructor(server: Server) {
    this.server = server
    // `localhost`, like the server behind it, so that its cookies are sent here too.
    this.app = `http://localhost:${(server.address() as AddressInfo).port}`
  }

  static async start(target: string): Promise<SlowServer> {
    const { hostname, port } = new URL(target)
    const server = createServer((incoming, answer) => {
      const pass = () => {
        const { method, url: path, headers } = incoming
        const forward = request({ hostname, port, method, path, headers }, (response) => {
          answer.writeHead(response.statusCode!, response.rawHeaders)
          response.pipe(answer)
        })
        forward.on('error', () => answer.destroy())
        incoming.pipe(forward)
      }
      if (slow.delay === Infinity) return
      if (slow.delay) setTimeout(pass, slow.delay)
      else pass()
    })
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
    const slow = new SlowServer(server)
    return slow
  }

  /**
   * Answers at once again, and has forgotten what it was asked, like a server that was started again.
   * Chromium holds back the next request for an address for 20 seconds while one is still waiting.
   */
  recover(): void {
    this.delay = 0
    this.server.closeAllConnections()
  }

  async stop(): Promise<void> {
    if (!this.server.listening) return
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }
}
