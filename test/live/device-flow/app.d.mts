export const CODE_TTL_SEC: number
export const TOKEN_TTL_SEC: number
export const INTERVAL_SEC: number
export interface Store {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown, ttlSec: number): Promise<void>
}
export function memoryStore(now: () => number): Store
export function createApp(deps: {
  store: Store
  now: () => number
  log?: (event: string, fields: unknown) => void
}): (request: Request, origin: string) => Promise<Response>
export function consoleLog(event: string, fields: unknown): void
