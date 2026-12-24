import type { Address, Hex } from 'viem'

export const CHAIN_ID: number
export const CAIP2: string
export const DEX: Address
export const USDC: Address
export const MODES: string[]
export const PROBES: string[]
export const LATE: number[]
export function cleanText(v: unknown): string
export interface PrivyRequest {
  version: 1
  method: 'POST'
  url: string
  body: { method: string; sponsor: boolean; params: { transaction?: { to: string; data: Hex; value: Hex }; calls?: { to: string; data: Hex }[] } }
  headers: Record<string, string>
}
export interface Deps {
  privy: {
    verify(token: string): Promise<string>
    wallet(userId: string): Promise<{ id: string; address: Address } | null>
    send(request: PrivyRequest, signature: string): Promise<string>
    sendWithJwt(walletId: string, body: PrivyRequest['body'], jwt: string, o: { idempotencyKey: string; expiresAt: number }): Promise<string>
    transaction(id: string): Promise<{ status: string; hash: string | null; walletId: string }>
  }
  rpc: unknown
  secret: string
  appId: string
  now: () => number
  log?: (event: string, fields: unknown) => void
}
export function createApp(deps: Deps): (request: Request) => Promise<Response>
export function consoleLog(event: string, fields: unknown): void
