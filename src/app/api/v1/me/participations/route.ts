import { connection } from 'next/server'

import { handleListMyParticipations } from '@/server/api/participations'
import { publicOrigin } from '@/server/config/public'
import { executionDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'

const handler = withErrors(
  (request: Request) => handleListMyParticipations(request, executionDeps()),
  () => ({ resourceMetadataUrl: `${publicOrigin()}/.well-known/oauth-protected-resource` }),
)

export async function GET(request: Request) {
  await connection() // see ../../quests/route.ts
  return handler(request)
}
