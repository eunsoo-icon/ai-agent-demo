import 'server-only'

import { createHash } from 'node:crypto'

import type { PrivyClient } from '@privy-io/node'
import { getAddress } from 'viem'

import type { SIGNER_STATES } from '@/server/db/schema'
import { ApiError } from '@/server/http/errors'

// The User's embedded wallet and whether our signer is attached with exactly our policy
// (FR-WAL-02, NFR-SEC-02, design §5.4). Account creation and every execution check this.

export type SignerState = (typeof SIGNER_STATES)[number]

export interface UserWallet {
  walletId: string
  /** EIP-55 */
  address: string
  signerState: SignerState
}

export interface WalletService {
  /** The User's Ethereum embedded wallet, or null if Privy has not created it yet. */
  findUserWallet(privyUserId: string): Promise<UserWallet | null>
}

export interface SignerConfig {
  signerId: string
  policyId: string
}

interface AdditionalSigner {
  signer_id: string
  override_policy_ids?: string[] | null
}

/**
 * `active` only when our signer is attached with exactly our one policy. Privy treats empty
 * `policyIds` as "no policy applies", so anything else must stop execution (design §5.4, U-08).
 */
export function signerStateOf(signers: readonly AdditionalSigner[] | null | undefined, cfg: SignerConfig): SignerState {
  const ours = (signers ?? []).filter((s) => s.signer_id === cfg.signerId)
  if (ours.length === 0) return 'missing'
  const ok = ours.every((s) => {
    const ids = s.override_policy_ids ?? []
    return ids.length === 1 && ids[0] === cfg.policyId
  })
  return ok ? 'active' : 'policy_mismatch'
}

export class PrivyWalletService implements WalletService {
  constructor(
    private readonly privy: PrivyClient,
    private readonly cfg: SignerConfig,
  ) {}

  async findUserWallet(privyUserId: string): Promise<UserWallet | null> {
    try {
      // The User's own embedded Ethereum wallet, as Privy links it to the user.
      const user = await this.privy.users()._get(privyUserId)
      const linked = user.linked_accounts.find(
        (a) =>
          a.type === 'wallet' &&
          'chain_type' in a &&
          a.chain_type === 'ethereum' &&
          'wallet_client_type' in a &&
          a.wallet_client_type === 'privy' &&
          'id' in a &&
          typeof a.id === 'string',
      ) as { id: string } | undefined
      if (!linked) return null
      const w = await this.privy.wallets().get(linked.id)
      return {
        walletId: w.id,
        address: getAddress(w.address),
        signerState: signerStateOf(w.additional_signers as AdditionalSigner[], this.cfg),
      }
    } catch (err) {
      if (err instanceof ApiError) throw err
      throw new ApiError('temporarily_unavailable', 'could not reach the wallet provider', { retryAfterSec: 10 })
    }
  }
}

/**
 * Test wallet. The test user's name picks the signer state, so tests can reach every branch:
 * a name containing `nosigner` has no signer, `badpolicy` has a signer with another policy, and
 * `nobalance` has a wallet whose balances cannot be read (FakeBalanceSource).
 */
export class FakeWalletService implements WalletService {
  /** Users whose signer was removed in the browser (the fake of `removeSigners`, design §4.4). */
  private readonly removed = new Set<string>()

  removeSigner(privyUserId: string): void {
    this.removed.add(privyUserId)
  }

  /** The fake of the browser's `addSigners` at sign-up (design §5.4), e.g. when rejoining. */
  addSigner(privyUserId: string): void {
    this.removed.delete(privyUserId)
  }

  async findUserWallet(privyUserId: string): Promise<UserWallet | null> {
    if (privyUserId.includes('nowallet')) return null
    const hex = createHash('sha256').update(`wallet:${privyUserId}`).digest('hex')
    const signerState: SignerState = privyUserId.includes('nosigner') || this.removed.has(privyUserId)
      ? 'missing'
      : privyUserId.includes('badpolicy')
        ? 'policy_mismatch'
        : 'active'
    const mark = privyUserId.includes('nobalance') ? 'nobalance-' : ''
    return { walletId: `fake-wallet-${mark}${hex.slice(0, 16)}`, address: getAddress(`0x${hex.slice(0, 40)}`), signerState }
  }
}
