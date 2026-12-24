import { connection } from 'next/server'

import { handleWalletBalances } from '@/server/api/wallet'
import { publicOrigin } from '@/server/config/public'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { withUsage } from '@/server/ops/usage'

const handler = withErrors(
  (request: Request) => handleWalletBalances(request, appDeps()),
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

const counted = withUsage('GET /api/v1/wallet/balances', handler, appDeps)

export async function GET(request: Request) {
  await connection() // see ../../quests/route.ts
  return counted(request)
}
