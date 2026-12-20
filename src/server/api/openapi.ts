import 'server-only'

import { z } from 'zod'

import { ERROR_STATUS } from '@/server/http/errors'
import { QuestSchema } from '@/server/quests/service'

// OpenAPI 3.1 for the agent API, generated from the same zod schemas the handlers use
// (FR-INT-03; design §10.1). English only (D-02). P2 publishes the signed-out endpoints; P3 adds
// the oauth2 security scheme and the account endpoints.

const QuestListSchema = z.object({ quests: z.array(QuestSchema) })

// token_required is answered with a bare WWW-Authenticate challenge, not a JSON body.
const BODY_ERROR_CODES = Object.keys(ERROR_STATUS).filter((c) => c !== 'token_required') as [string, ...string[]]

const ErrorSchema = z.object({
  error: z.enum(BODY_ERROR_CODES),
  error_description: z.string().optional().describe('English, for developers. Never contains account data.'),
})

function components() {
  const registry = z.registry<{ id: string }>()
  registry.add(QuestSchema, { id: 'Quest' })
  registry.add(QuestListSchema, { id: 'QuestList' })
  registry.add(ErrorSchema, { id: 'Error' })
  const { schemas } = z.toJSONSchema(registry, { uri: (id) => `#/components/schemas/${id}` }) as {
    schemas: Record<string, Record<string, unknown>>
  }
  // Component schemas are embedded in the document, so they carry neither $schema nor $id.
  for (const s of Object.values(schemas)) {
    delete s.$schema
    delete s.$id
  }
  return schemas
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const errorResponse = (description: string) => ({ description, content: { 'application/json': { schema: ref('Error') } } })

const poppyHeaders = [{ $ref: '#/components/parameters/PoppySession' }, { $ref: '#/components/parameters/PoppyVersion' }]

const commonErrors = {
  '400': errorResponse('`invalid_session`, `session_ended`, `version_unsupported` or `invalid_request`.'),
  '429': {
    ...errorResponse('`rate_limited`. Wait for `Retry-After` seconds before sending the request again.'),
    headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
  },
}

export function buildOpenApi(publicOrigin: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'agent-quest API',
      version: '1.0.0-p2',
      description: [
        'Testnet quests a personal agent can do for its user. Rewards are points for a leaderboard; points have no cash value.',
        '',
        'Every request from a Personal Agent carries `Poppy-Session` and `Poppy-Version: 1.0` (Personal Agent Protocol 1.0).',
        'Endpoints that do not need the Session still verify the header when it is sent and reject a bad one with `invalid_session`.',
        'Never send tokens or Session JWTs in the URL.',
        '',
        'Errors are `{ "error": "<code>", "error_description": "..." }`. Responses with 429 or 503 include `Retry-After` in seconds.',
        'The service does not read an `Idempotency-Key` header: joining a quest (coming with sign-in) is idempotent by account and quest.',
      ].join('\n'),
    },
    servers: [{ url: `${new URL(publicOrigin).origin}/api/v1` }],
    paths: {
      '/quests': {
        get: {
          operationId: 'listQuests',
          summary: 'List quests',
          description: 'Published quests with their rewards and whether they can be joined now.',
          parameters: poppyHeaders,
          responses: {
            '200': { description: 'Quests.', content: { 'application/json': { schema: ref('QuestList') } } },
            ...commonErrors,
          },
        },
      },
      '/quests/{questId}': {
        get: {
          operationId: 'getQuest',
          summary: 'Get one quest',
          parameters: [{ name: 'questId', in: 'path', required: true, schema: { type: 'string' } }, ...poppyHeaders],
          responses: {
            '200': { description: 'The quest.', content: { 'application/json': { schema: ref('Quest') } } },
            '404': errorResponse('`quest_not_found`.'),
            ...commonErrors,
          },
        },
      },
    },
    components: {
      schemas: components(),
      parameters: {
        PoppySession: {
          name: 'Poppy-Session',
          in: 'header',
          required: false,
          description: 'Session JWT (Personal Agent Protocol 1.0 §5.2). Required on endpoints that use Session claims.',
          schema: { type: 'string' },
        },
        PoppyVersion: {
          name: 'Poppy-Version',
          in: 'header',
          required: false,
          description: 'Protocol version, `major.minor`. Required whenever `Poppy-Session` is sent. This service speaks 1.x.',
          schema: { type: 'string', pattern: '^\\d+\\.\\d+$', examples: ['1.0'] },
        },
      },
    },
  }
}
