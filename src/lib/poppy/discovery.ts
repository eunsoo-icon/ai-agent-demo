import { PUBLIC_ORIGIN, SERVICE_NAME } from '@/lib/config'

// /.well-known/poppy.json (Poppy 1.0 spec §3).
// P1 is signed-out only: no `auth` block, and /.well-known/oauth-protected-resource returns 404.
export function buildPoppyJson() {
  const host = new URL(PUBLIC_ORIGIN).host
  return {
    protocol_version: '1.0',
    organization: {
      name: SERVICE_NAME,
      domain: host,
    },
    apis: [
      {
        type: 'openapi',
        url: `${PUBLIC_ORIGIN}/api/v1/openapi.json`,
        description: 'List quests and their rewards.',
      },
    ],
  }
}
