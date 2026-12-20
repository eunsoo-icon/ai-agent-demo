import 'server-only'

import { SERVICE_NAME } from '@/server/config/public'

// /.well-known/poppy.json (spec §3, §3.1; design §3.1).
// Until P3 this is signed-out only: no `auth` block, and /.well-known/oauth-protected-resource is
// not served (spec §3.2 first item).

export function buildPoppyJson(publicOrigin: string) {
  const origin = new URL(publicOrigin)
  return {
    protocol_version: '1.0',
    organization: {
      name: SERVICE_NAME,
      // The host that serves the document, with its port when that isn't 443 (spec §3.1).
      domain: origin.host,
    },
    apis: [
      {
        type: 'openapi',
        url: `${origin.origin}/api/v1/openapi.json`,
        description: 'Testnet quests: list quests and see their point rewards. Points have no cash value.',
      },
    ],
  }
}

/**
 * True when the request reached us on the public host. Other hosts (e.g. Vercel preview URLs) get
 * 404 so the document is never served with a `domain` that is not the serving host (design §2.5).
 */
export function isPublicHost(request: Request, publicOrigin: string): boolean {
  const host = request.headers.get('host') ?? new URL(request.url).host
  return host.toLowerCase() === new URL(publicOrigin).host.toLowerCase()
}

export function handlePoppyJson(request: Request, publicOrigin: string): Response {
  if (!isPublicHost(request, publicOrigin)) return new Response('Not Found', { status: 404 })
  return Response.json(buildPoppyJson(publicOrigin), { headers: { 'Cache-Control': 'public, max-age=300' } })
}
