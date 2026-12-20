import 'server-only'

import type { AgentKeyResolver, ClientDocument } from '@/server/poppy/agentKeys'
import { ApiError } from '@/server/http/errors'
import { assertAgentUrl } from '@/server/poppy/safeFetch'

// Personal Agent as an OAuth client (spec §4.1): client_id is the URL of its metadata document.

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]'])

/** RFC 8252 §7.3 loopback redirect: http, a loopback IP literal (not "localhost"). */
function isLoopbackRedirect(u: URL): boolean {
  return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname.toLowerCase())
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

/**
 * Whether a `redirect_uris` entry is allowed (spec §4.1): an HTTPS URL on the client_id's domain,
 * or a loopback redirect URI. No fragment, no credentials.
 */
export function isAllowedRedirectUri(clientId: string, raw: string): boolean {
  const u = parseUrl(raw)
  if (!u || u.hash || u.username || u.password) return false
  if (isLoopbackRedirect(u)) return true
  return u.protocol === 'https:' && u.host.toLowerCase() === new URL(clientId).host.toLowerCase()
}

/**
 * Exact match against a registered entry, except the port of a loopback redirect URI
 * (spec §4.2, RFC 8252 §7.3). Returns the registered entry that matched.
 */
export function matchRedirectUri(clientId: string, registered: readonly string[], requested: string): string | null {
  const req = parseUrl(requested)
  if (!req) return null
  for (const entry of registered) {
    if (!isAllowedRedirectUri(clientId, entry)) continue
    if (entry === requested) return entry
    const reg = new URL(entry)
    if (
      isLoopbackRedirect(reg) &&
      isLoopbackRedirect(req) &&
      reg.hostname.toLowerCase() === req.hostname.toLowerCase() &&
      reg.pathname === req.pathname &&
      reg.search === req.search &&
      !req.hash &&
      !req.username &&
      !req.password
    ) {
      return entry
    }
  }
  return null
}

export class ClientLoadError extends Error {}

/** Fetches and checks the client metadata (spec §4.1). Throws ClientLoadError with a safe message. */
export async function loadClient(keys: AgentKeyResolver, clientId: string | null): Promise<ClientDocument> {
  if (!clientId) throw new ClientLoadError('client_id is missing')
  try {
    assertAgentUrl(clientId)
    return await keys.document(clientId)
  } catch (err) {
    if (err instanceof ApiError) throw new ClientLoadError(err.message)
    throw err
  }
}
