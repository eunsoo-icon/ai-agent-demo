import 'server-only'

import type { Env } from '@/server/config/env'

// Which release is running (GET /api/version). The release workflow passes the tag, commit and
// deploy time to `vercel deploy --env`; a local or dashboard-made build has none and says "dev".

export interface VersionInfo {
  version: string
  commit: string | null
  deployedAt: string | null
  environment: string
}

export function versionInfo(env: Pick<Env, 'APP_VERSION' | 'APP_COMMIT_SHA' | 'APP_DEPLOYED_AT' | 'VERCEL_ENV' | 'NODE_ENV'>): VersionInfo {
  return {
    version: env.APP_VERSION ?? 'dev',
    commit: env.APP_COMMIT_SHA ?? null,
    deployedAt: env.APP_DEPLOYED_AT ?? null,
    environment: env.VERCEL_ENV ?? env.NODE_ENV,
  }
}

export function handleVersion(env: Parameters<typeof versionInfo>[0]): Response {
  return Response.json(versionInfo(env), { headers: { 'Cache-Control': 'no-store' } })
}

/** The footer's short form: the tag and, when known, the first 7 characters of the commit. */
export function versionLabel(info: Pick<VersionInfo, 'version' | 'commit'>): string {
  return info.commit ? `${info.version} (${info.commit.slice(0, 7)})` : info.version
}
