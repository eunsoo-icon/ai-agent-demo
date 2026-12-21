import 'server-only'

import { APIError, type PrivyClient } from '@privy-io/node'
import type { Address, Hex } from 'viem'

import { createLogger } from '@/server/log'

import type { TxRequest } from './templates'

// The only module that asks Privy to sign or send with a User's wallet (NFR-SEC-01, design §6.2).
// ESLint forbids wallet RPC calls anywhere else (eslint.config.mjs, T-01-c). Callers hand it a
// template's output and an idempotency key; it never sees agent input.

const log = createLogger('executor')

export type ProviderTxStatus =
  | 'broadcasted'
  | 'confirmed'
  | 'execution_reverted'
  | 'failed'
  | 'replaced'
  | 'finalized'
  | 'provider_error'
  | 'pending'

export interface ProviderTransaction {
  id: string
  status: ProviderTxStatus
  hash: Hex | null
  userOpHash: Hex | null
}

export type SubmitOutcome =
  | { kind: 'accepted'; transactionId: string; userOpHash: Hex | null }
  /** This reference already has a transaction: an earlier submission got through (design §6.4). */
  | { kind: 'duplicate_reference' }
  | { kind: 'policy_denied' }
  /** Privy simulates first; a revert there stops the request (design §5.3). */
  | { kind: 'simulation_failed' }
  /** Our signer key was refused: the key may have left the quorum (design §12.5). */
  | { kind: 'unauthorized' }
  /** 5xx, timeout or network: the outcome is unknown. */
  | { kind: 'unavailable' }
  /** Any other 4xx: a bug on our side, never retried blindly. */
  | { kind: 'rejected' }

export interface SubmitInput {
  walletId: string
  wallet: Address
  tx: TxRequest
  /** `{participation id}:{attempt}`, used as both idempotency key and reference_id (design §6.4). */
  key: string
}

/** Provider calls that fail with no answer throw this; callers answer 503 and try again later. */
export class ProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderUnavailableError'
  }
}

export interface TxExecutor {
  /** True when each execution is a gas-sponsored UserOperation (Privy). False only on the local test chain. */
  readonly sponsored: boolean
  submit(input: SubmitInput): Promise<SubmitOutcome>
  getTransaction(transactionId: string): Promise<ProviderTransaction>
  /** The transaction sent with this reference_id, or null. */
  findByReference(referenceId: string): Promise<ProviderTransaction | null>
}

function errorText(err: APIError): string {
  return JSON.stringify(err.error ?? err.message)
}

/** Maps a Privy error to an outcome (design §6.4 response handling, P1 실측). */
export function classifySubmitError(err: unknown): SubmitOutcome {
  if (!(err instanceof APIError) || err.status === undefined) return { kind: 'unavailable' }
  if (err.status >= 500) return { kind: 'unavailable' }
  if (err.status === 401 || err.status === 403) return { kind: 'unauthorized' }
  const text = errorText(err)
  if (text.includes('reference_id already exists')) return { kind: 'duplicate_reference' }
  if (text.includes('policy_violation')) return { kind: 'policy_denied' }
  if (text.includes('execution reverted')) return { kind: 'simulation_failed' }
  if (err.status === 408 || err.status === 409 || err.status === 429) return { kind: 'unavailable' }
  return { kind: 'rejected' }
}

const hexOrNull = (v: unknown): Hex | null => (typeof v === 'string' && /^0x[0-9a-fA-F]+$/.test(v) ? (v as Hex) : null)

export interface PrivyExecutorConfig {
  appId: string
  appSecret: string
  /** PKCS#8 base64 P-256 key of our signer quorum. */
  authorizationPrivateKey: string
  apiBaseUrl?: string
}

export class PrivyExecutor implements TxExecutor {
  readonly sponsored = true

  constructor(
    private readonly privy: PrivyClient,
    private readonly cfg: PrivyExecutorConfig,
  ) {}

  async submit(input: SubmitInput): Promise<SubmitOutcome> {
    try {
      const res = await this.privy.wallets().ethereum().sendTransaction(input.walletId, {
        caip2: `eip155:${input.tx.chainId}`,
        sponsor: true,
        reference_id: input.key,
        idempotency_key: input.key,
        params: { transaction: { chain_id: input.tx.chainId, to: input.tx.to, data: input.tx.data, value: input.tx.value } },
        authorization_context: { authorization_private_keys: [this.cfg.authorizationPrivateKey] },
      })
      if (!res.transaction_id) {
        log.error('sponsored transaction accepted without a transaction id')
        return { kind: 'rejected' }
      }
      return { kind: 'accepted', transactionId: res.transaction_id, userOpHash: hexOrNull(res.user_operation_hash) }
    } catch (err) {
      const outcome = classifySubmitError(err)
      // Error bodies carry Privy's reason, never our key; the logger masks token shapes anyway.
      log.warn('transaction not accepted', {
        outcome: outcome.kind,
        status: err instanceof APIError ? err.status : undefined,
        error: err,
      })
      return outcome
    }
  }

  async getTransaction(transactionId: string): Promise<ProviderTransaction> {
    try {
      const t = await this.privy.transactions().get(transactionId)
      return { id: t.id, status: t.status, hash: hexOrNull(t.transaction_hash), userOpHash: hexOrNull(t.user_operation_hash) }
    } catch (err) {
      throw new ProviderUnavailableError(`transaction lookup failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** GET /v1/transactions?reference_id= is not in the Node SDK (design §6.3); app-secret Basic auth. */
  async findByReference(referenceId: string): Promise<ProviderTransaction | null> {
    const base = this.cfg.apiBaseUrl ?? 'https://api.privy.io'
    const basic = Buffer.from(`${this.cfg.appId}:${this.cfg.appSecret}`).toString('base64')
    let res: Response
    try {
      res = await fetch(`${base}/v1/transactions?reference_id=${encodeURIComponent(referenceId)}`, {
        headers: { 'privy-app-id': this.cfg.appId, authorization: `Basic ${basic}` },
        signal: AbortSignal.timeout(10_000),
      })
    } catch (err) {
      throw new ProviderUnavailableError(`reference lookup failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (!res.ok) throw new ProviderUnavailableError(`reference lookup failed: HTTP ${res.status}`)
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    const list = (Array.isArray(body?.transactions) ? body.transactions : Array.isArray(body?.data) ? body.data : []) as Record<
      string,
      unknown
    >[]
    const t = list.find((x) => x.reference_id === referenceId)
    if (!t || typeof t.id !== 'string') return null
    return {
      id: t.id,
      status: String(t.status) as ProviderTxStatus,
      hash: hexOrNull(t.transaction_hash),
      userOpHash: hexOrNull(t.user_operation_hash),
    }
  }
}
