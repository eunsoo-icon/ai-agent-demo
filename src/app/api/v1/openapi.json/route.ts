import { PUBLIC_ORIGIN, SERVICE_NAME } from '@/lib/config'

const spec = {
  openapi: '3.1.0',
  info: {
    title: `${SERVICE_NAME} API`,
    version: '0.1.0',
    description: 'Quests a personal agent can do for its user. Send Poppy-Session and Poppy-Version headers.',
  },
  servers: [{ url: `${PUBLIC_ORIGIN}/api/v1` }],
  paths: {
    '/quests': {
      get: {
        operationId: 'listQuests',
        summary: 'List quests and their point rewards',
        responses: {
          '200': {
            description: 'Quests',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['quests'],
                  properties: { quests: { type: 'array', items: { $ref: '#/components/schemas/Quest' } } },
                },
              },
            },
          },
          '400': { description: 'invalid_session or version_unsupported' },
        },
      },
    },
  },
  components: {
    schemas: {
      Quest: {
        type: 'object',
        required: ['id', 'title', 'description', 'points', 'chain', 'verification', 'available'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          points: { type: 'integer' },
          chain: { type: ['string', 'null'], enum: ['base-sepolia', null] },
          verification: { type: 'string', enum: ['account', 'onchain', 'referral'] },
          available: { type: 'boolean', description: 'False until joining is supported.' },
        },
      },
    },
  },
}

export function GET() {
  return Response.json(spec, { headers: { 'Cache-Control': 'public, max-age=300' } })
}
