import { createAccount, type Account } from '@/server/accounts/service'
import { FakeIdentityProvider } from '@/server/auth/identity'
import type { Db } from '@/server/db/client'
import { FakeWalletService } from '@/server/wallet/service'

import { TEST_HMAC_KEYS } from './app'

/** An account for the fake test user `name`, created the way sign-up creates it (design §4.1). */
export async function createTestAccount(db: Db, name: string, now = new Date()): Promise<Account> {
  const identity = FakeIdentityProvider.identityFor(name)
  const wallet = await new FakeWalletService().findUserWallet(identity.privyUserId)
  const { account } = await createAccount(db, { identity, wallet, via: 'web' }, { hmacKeys: TEST_HMAC_KEYS, now })
  return account
}
