import { connection } from 'next/server'

import { getEnv } from '@/server/config/env'
import { versionInfo, versionLabel } from '@/server/ops/version'

// The running release in the footer, read per request like GET /api/version (the release workflow
// sets APP_* as runtime env, so a build-time read would always say "dev"). Links to the full record.
export async function VersionTag() {
  await connection()
  const info = versionInfo(getEnv())
  return (
    // A JSON route handler, not a page: a full browser request, not client-side navigation.
    // eslint-disable-next-line @next/next/no-html-link-for-pages
    <a href="/api/version" title={info.deployedAt ?? undefined}>
      {versionLabel(info)}
    </a>
  )
}
