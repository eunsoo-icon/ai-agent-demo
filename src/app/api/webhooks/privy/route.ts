import { connection } from 'next/server'

import { executionDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'
import { handlePrivyWebhook } from '@/server/ops/webhook'

const handler = withErrors((request: Request) => handlePrivyWebhook(request, executionDeps()))

export async function POST(request: Request) {
  await connection() // per request; never prerendered
  return handler(request)
}
