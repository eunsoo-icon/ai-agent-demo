import { connection } from 'next/server'

import { getEnv } from '@/server/config/env'
import { handleVersion } from '@/server/ops/version'

// Which release is running: { version, commit, deployedAt, environment }. Public, no account data.
export async function GET() {
  await connection() // per request; never prerendered
  return handleVersion(getEnv())
}
