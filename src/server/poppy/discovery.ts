import 'server-only'

import { SERVICE_NAME } from '@/server/config/public'
import { SCOPE_DESCRIPTIONS, SCOPE_HINTS, SCOPES } from '@/server/oauth/scopes'

// /.well-known/poppy.json and the two OAuth metadata documents (spec §3, §3.1, §3.2; design §3.1).
// From P3 the `auth` block and both metadata documents are published together (guide: "publish
// protected resource and authorization server metadata together").

export function buildPoppyJson(publicOrigin: string) {
  const origin = new URL(publicOrigin)
  return {
    protocol_version: '1.0',
    organization: {
      name: SERVICE_NAME,
      // The host that serves the document, with its port when that isn't 443 (spec §3.1).
      domain: origin.host,
    },
    // One authorization server, so `issuer` is left out (spec §3.1).
    auth: {
      scopes: SCOPE_DESCRIPTIONS,
      scope_hints: SCOPE_HINTS,
    },
    apis: [
      {
        type: 'openapi',
        url: `${origin.origin}/api/v1/openapi.json`,
        description: 'Testnet quests: list quests, sign in, and see your wallet and points. Points have no cash value.',
      },
    ],
  }
}

/** RFC 9728 (spec §3.2): resource is exactly https://{domain}, and names our issuer. */
export function buildProtectedResourceMetadata(publicOrigin: string) {
  const origin = new URL(publicOrigin).origin
  return {
    resource: origin,
    authorization_servers: [origin],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'],
  }
}

/** RFC 8414 (spec §3.2; design §3.1). No DPoP or PAR fields: we offer neither (spec §4.2, §4.5). */
export function buildAuthorizationServerMetadata(publicOrigin: string) {
  const origin = new URL(publicOrigin).origin
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    grant_types_supported: ['authorization_code', 'refresh_token'],
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['private_key_jwt'],
    token_endpoint_auth_signing_alg_values_supported: ['ES256', 'PS384'],
    revocation_endpoint_auth_methods_supported: ['private_key_jwt'],
    revocation_endpoint_auth_signing_alg_values_supported: ['ES256', 'PS384'],
    scopes_supported: [...SCOPES],
    protected_resources: [origin],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  }
}

/**
 * True when the request reached us on the public host. Other hosts (e.g. Vercel preview URLs) get
 * 404 so these documents are never served with a `domain` that is not the serving host (design §2.5).
 */
export function isPublicHost(request: Request, publicOrigin: string): boolean {
  const host = request.headers.get('host') ?? new URL(request.url).host
  return host.toLowerCase() === new URL(publicOrigin).host.toLowerCase()
}

function publicJson(request: Request, publicOrigin: string, body: unknown): Response {
  if (!isPublicHost(request, publicOrigin)) return new Response('Not Found', { status: 404 })
  return Response.json(body, { headers: { 'Cache-Control': 'public, max-age=300' } })
}

export const handlePoppyJson = (request: Request, publicOrigin: string) => publicJson(request, publicOrigin, buildPoppyJson(publicOrigin))
export const handleProtectedResource = (request: Request, publicOrigin: string) =>
  publicJson(request, publicOrigin, buildProtectedResourceMetadata(publicOrigin))
export const handleAuthorizationServer = (request: Request, publicOrigin: string) =>
  publicJson(request, publicOrigin, buildAuthorizationServerMetadata(publicOrigin))
