import { COMPANY_ID, PUBLIC_ORIGIN } from '@/lib/config'

import { PoppyError } from './errors'
import { verifyPoppySession, type PoppySession } from './session'

const SUPPORTED_MAJOR = '1'

/**
 * Reads the Poppy headers of an API request.
 * - No Poppy-Session: a plain (browser or anonymous) caller, returns null.
 * - Poppy-Session present: must carry a supported Poppy-Version and verify, or this throws PoppyError.
 */
export async function readPoppySession(request: Request): Promise<PoppySession | null> {
  const sessionJwt = request.headers.get('poppy-session')
  if (!sessionJwt) return null

  const version = request.headers.get('poppy-version')
  if (!version || version.split('.')[0] !== SUPPORTED_MAJOR) {
    throw new PoppyError('version_unsupported', `Poppy-Version ${version ?? '(missing)'} not supported`)
  }

  const auth = request.headers.get('authorization')
  const accessToken = auth?.match(/^(?:Bearer|DPoP) (.+)$/i)?.[1] ?? null

  return verifyPoppySession(sessionJwt, { method: request.method, url: request.url }, accessToken, {
    audience: COMPANY_ID,
    publicOrigin: PUBLIC_ORIGIN,
  })
}
