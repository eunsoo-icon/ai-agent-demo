import { connection } from 'next/server'

import { handleMe } from '@/server/api/me'
import { publicOrigin } from '@/server/config/public'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'

const handler = withErrors(
  (request: Request) => handleMe(request, appDeps()),
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

export async function GET(request: Request) {
  await connection() // see ../quests/route.ts
  return handler(request)
}
