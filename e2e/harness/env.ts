/** What the global setup tells the tests, through the environment that the workers inherit. */
export interface Stage {
  /** Address of the app, equal to its APP_BASE_URL. */
  app: string
  /** Origin of the storage, equal to R2_ENDPOINT. */
  storage: string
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

/** The app takes the first free port; pages of other origins in the tests use the next ones. */
export const APP_PORTS = [8130, 8139] as const
export const STORAGE_PORTS = [9130, 9139] as const

/** Servers of one test alone (support/deployment.ts), one port for each worker of Playwright. */
export const DEPLOYMENT_PORTS = Array.from({ length: 10 }, (_, index) => 8140 + index)
