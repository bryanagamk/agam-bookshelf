/** The ports of this run alone, see ports.ts. The lists have one for each worker of Playwright. */
export interface Ports {
  app: number
  storage: number
  /** Servers of one test alone (support/deployment.ts). */
  deployments: number[]
  /** Pages of other origins. */
  foreign: number[]
}

/** What the global setup tells the tests, through the environment that the workers inherit. */
export interface Stage {
  /** Address of the app, equal to its APP_BASE_URL. */
  app: string
  /** Origin of the storage, equal to R2_ENDPOINT. */
  storage: string
  ports: Ports
  admin: { email: string; password: string }
  serverLog: string
  /** The server that is tested, and the same app as if it were the next version. */
  binaries: { current: string; next: string }
  /** What every server of the tests gets: no internet, and the storage. */
  serverEnv: Record<string, string>
}

const KEY = 'AGAM_E2E_STAGE'

export function publishStage(stage: Stage): void {
  process.env[KEY] = JSON.stringify(stage)
}

export function stage(): Stage {
  const value = process.env[KEY]
  if (!value) throw new Error('the global setup did not run')
  return JSON.parse(value) as Stage
}
