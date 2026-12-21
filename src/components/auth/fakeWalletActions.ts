'use server'

import { getEnv } from '@/server/config/env'
import { appDeps } from '@/server/context'
import { FakeWalletService } from '@/server/wallet/service'
import { currentWebSession } from '@/server/web/session'

// Test mode only (WALLET_PROVIDER=fake, refused in production by env.ts): the fakes of the
// browser's addSigners() at sign-up (design §5.4) and removeSigners() before withdrawal (design
// §4.4). Both do nothing in any other mode.

async function fakeWallet(change: (w: FakeWalletService, privyUserId: string) => void): Promise<boolean> {
  if (getEnv().WALLET_PROVIDER !== 'fake') return false
  const wallets = appDeps().wallets
  const session = await currentWebSession()
  if (!session || !(wallets instanceof FakeWalletService)) return false
  change(wallets, session.privyUserId)
  return true
}

export async function addFakeSignerAction(): Promise<boolean> {
  return fakeWallet((w, id) => w.addSigner(id))
}

export async function removeFakeSignerAction(): Promise<boolean> {
  return fakeWallet((w, id) => w.removeSigner(id))
}
