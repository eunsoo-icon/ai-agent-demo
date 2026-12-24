import 'server-only'

import { z } from 'zod'

import { CHAINS } from '../../../config/chains'

import { ERROR_STATUS } from '@/server/http/errors'
import { DEVICE_CLIENT_ID, DEVICE_CODE_TTL_SEC, DEVICE_GRANT_TYPE, DEVICE_POLL_INTERVAL_SEC, MAX_AGENT_NAME } from '@/server/oauth/device'
import { DEVICE_SCOPES, SCOPE_DESCRIPTIONS, type Scope } from '@/server/oauth/scopes'
import { LeaderboardSchema, PointsHistorySchema } from '@/server/points/service'
import { ParticipationListSchema, ParticipationSchema } from '@/server/quests/participation'
import { QuestSchema } from '@/server/quests/service'

import { MeSchema, SetReferrerSchema } from './me'
import { WalletBalancesSchema } from './wallet'

// OpenAPI 3.1 for the agent API, generated from the same zod schemas the handlers use
// (FR-INT-03; design §10.1). English only (D-02). P3 adds the oauth2 security scheme, whose scope
// texts are the poppy.json auth.scopes texts (spec §4.7), and the account endpoint. P4 adds joining a
// quest and reading participations. P5 adds point history, setting a referrer and the leaderboard. P7
// adds wallet balances and device sign-in for agents without Poppy support (design §18.7.2).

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
  registry.add(MeSchema, { id: 'Me' })
  registry.add(ParticipationSchema, { id: 'Participation' })
  registry.add(ParticipationListSchema, { id: 'ParticipationList' })
  registry.add(PointsHistorySchema, { id: 'PointsHistory' })
  registry.add(SetReferrerSchema, { id: 'SetReferrer' })
  registry.add(LeaderboardSchema, { id: 'Leaderboard' })
  registry.add(WalletBalancesSchema, { id: 'WalletBalances' })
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

/** Works signed out; a token with the scope adds the caller's own data. */
const optionalScope = (scope: Scope) => [{}, ...requiredScope(scope)]
/** Poppy first. A device token works only where its scopes reach (OpenAPI 3.1: roles for http bearer). */
const requiredScope = (scope: Scope) => [{ poppyOAuth: [scope] }, ...(DEVICE_SCOPES.includes(scope) ? [{ deviceToken: [scope] }] : [])]

const deviceErrors = {
  '400': errorResponse('An OAuth error (RFC 6749 §5.2, RFC 8628 §3.5).'),
  '429': {
    ...errorResponse('`rate_limited`. Wait for `Retry-After` seconds.'),
    headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
  },
  '503': {
    ...errorResponse('`temporarily_unavailable`: device sign-in is turned off for now.'),
    headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
  },
}
const deviceForm = (properties: Record<string, unknown>, required: string[]) => ({
  required: true,
  content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties, required } } },
})
const deviceClientId = { type: 'string', const: DEVICE_CLIENT_ID, description: 'The same fixed value for every agent. Not a secret.' }

/** RFC 8628 for agents that do not support Poppy. Not advertised in the Poppy or OAuth metadata. */
const devicePaths = {
  '/device/code': {
    post: {
      operationId: 'startDeviceSignIn',
      summary: 'Device sign-in, step 1: get a code (only for agents without Poppy support)',
      description:
        'Show the user `verification_uri_complete` as a link, and `user_code`. They sign in, pick permissions and approve in their browser. Then poll `/device/token`. If you already hold an unexpired token, use it instead of starting again.',
      security: [],
      requestBody: deviceForm(
        {
          client_id: deviceClientId,
          scope: { type: 'string', description: `Space-separated. One or more of: ${DEVICE_SCOPES.join(' ')}. Ask only for what you need.`, examples: ['quests:read wallet:read'] },
          agent_name: { type: 'string', description: `Your name, shown to the user as unverified. At most ${MAX_AGENT_NAME} characters are kept.` },
        },
        ['client_id', 'scope'],
      ),
      responses: {
        '200': {
          description: 'The codes. Keep `device_code` to yourself; show the user the link and `user_code`.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  device_code: { type: 'string' },
                  user_code: { type: 'string', examples: ['BCDF-GHJK'] },
                  verification_uri: { type: 'string', format: 'uri' },
                  verification_uri_complete: { type: 'string', format: 'uri' },
                  expires_in: { type: 'integer', examples: [DEVICE_CODE_TTL_SEC] },
                  interval: { type: 'integer', examples: [DEVICE_POLL_INTERVAL_SEC] },
                },
                required: ['device_code', 'user_code', 'verification_uri', 'verification_uri_complete', 'expires_in', 'interval'],
              },
            },
          },
        },
        ...deviceErrors,
      },
    },
  },
  '/device/token': {
    post: {
      operationId: 'pollDeviceToken',
      summary: 'Device sign-in, step 2: poll for the token',
      description: [
        'Call every `interval` seconds until the user answers; no need to wait for them to say so.',
        '`authorization_pending`: keep polling. `slow_down`: add 5 seconds to the interval. `access_denied`: the user declined, stop. `expired_token` or `invalid_grant`: start again only if the user still wants to connect.',
      ].join(' '),
      security: [],
      requestBody: deviceForm(
        { grant_type: { type: 'string', const: DEVICE_GRANT_TYPE }, client_id: deviceClientId, device_code: { type: 'string' } },
        ['grant_type', 'client_id', 'device_code'],
      ),
      responses: {
        '200': {
          description:
            'The token. Keep it in your secret store and reuse it until it expires; there is no refresh token. The user picks how long it lasts (`expires_in`) and may approve fewer scopes (`scope`). Never show it to the user.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  access_token: { type: 'string' },
                  token_type: { type: 'string', const: 'Bearer' },
                  expires_in: { type: 'integer' },
                  scope: { type: 'string' },
                  note: { type: 'string' },
                },
                required: ['access_token', 'token_type', 'expires_in', 'scope'],
              },
            },
          },
        },
        ...deviceErrors,
      },
    },
  },
  '/device/revoke': {
    post: {
      operationId: 'revokeDeviceToken',
      summary: 'End a device connection',
      description: 'Send the token you hold when the user asks you to disconnect. Always 200 for a well-formed request.',
      security: [],
      requestBody: deviceForm({ token: { type: 'string' } }, ['token']),
      responses: { '200': { description: 'The connection is ended, or there was none.' }, '400': deviceErrors['400'], '429': deviceErrors['429'] },
    },
  },
}

const authErrors = {
  '401': {
    description:
      'No token (`WWW-Authenticate: Bearer` naming the scope, no body) or `invalid_token`: sign in again, or refresh the token if you have a refresh token.',
  },
  '403': errorResponse('`insufficient_scope`. `WWW-Authenticate` names the scope to ask for.'),
}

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
      version: '1.1.0-p7',
      description: [
        'Testnet quests a personal agent can do for its user. Rewards are points for a leaderboard; points have no cash value.',
        '',
        'If you support the Personal Agent Protocol (Poppy), sign in with `poppyOAuth`. If you do not, use device sign-in: POST `/device/code`, show the user the link, poll `/device/token`, then send the token as `Authorization: Bearer` (`deviceToken`). Keep that token in your secret store and reuse it until it expires.',
        '',
        'Every request from a Poppy agent carries `Poppy-Session` and `Poppy-Version: 1.0` (Personal Agent Protocol 1.0).',
        'Endpoints that do not need the Session still verify the header when it is sent and reject a bad one with `invalid_session`.',
        'Never send tokens or Session JWTs in the URL.',
        '',
        'Signed-in requests of a Poppy agent also carry `Authorization: Bearer <access_token>` from Direct Sign-In (see `poppyOAuth`).',
        'Requests with a device token carry no Poppy headers; `Poppy-Session` together with a device token is refused with `invalid_request`.',
        'Errors are `{ "error": "<code>", "error_description": "..." }`. Responses with 429 or 503 include `Retry-After` in seconds.',
        'The service does not read an `Idempotency-Key` header: joining a quest is idempotent by account and quest, so sending the same POST again is always safe.',
      ].join('\n'),
    },
    servers: [{ url: `${new URL(publicOrigin).origin}/api/v1` }],
    paths: {
      ...devicePaths,
      '/quests': {
        get: {
          operationId: 'listQuests',
          summary: 'List quests',
          description:
            'Published quests with their rewards and whether they can be joined now. With a `quests:read` token, each quest also has `my_status`.',
          parameters: poppyHeaders,
          security: optionalScope('quests:read'),
          responses: {
            '200': { description: 'Quests.', content: { 'application/json': { schema: ref('QuestList') } } },
            ...authErrors,
            ...commonErrors,
          },
        },
      },
      '/quests/{questId}': {
        get: {
          operationId: 'getQuest',
          summary: 'Get one quest',
          parameters: [{ name: 'questId', in: 'path', required: true, schema: { type: 'string' } }, ...poppyHeaders],
          security: optionalScope('quests:read'),
          responses: {
            '200': { description: 'The quest.', content: { 'application/json': { schema: ref('Quest') } } },
            ...authErrors,
            '404': errorResponse('`quest_not_found`.'),
            ...commonErrors,
          },
        },
      },
      '/quests/{questId}/participations': {
        post: {
          operationId: 'joinQuest',
          summary: 'Join a quest',
          description: [
            'Runs the quest for the signed-in User: a fixed transaction from their wallet on Base Sepolia, gas paid by the service.',
            'The body must be empty or `{}`; nothing in the request shapes the transaction.',
            'Idempotent per account and quest: sending it again returns the same participation. When the last attempt failed and',
            '`failure.retryable` is true, it starts the next attempt. Waits up to about 15 seconds for the chain.',
            'Referral rewards are given automatically and cannot be joined.',
          ].join(' '),
          parameters: [{ name: 'questId', in: 'path', required: true, schema: { type: 'string' } }, ...poppyHeaders],
          security: requiredScope('quests:execute'),
          requestBody: {
            required: false,
            content: { 'application/json': { schema: { type: 'object', additionalProperties: false, maxProperties: 0 } } },
          },
          responses: {
            '200': { description: 'Finished: `confirmed` (points credited) or `failed`.', content: { 'application/json': { schema: ref('Participation') } } },
            '202': {
              description: 'Still running (`requested` or `submitted`). Poll `Location` after `poll_after_seconds`.',
              headers: { Location: { schema: { type: 'string' } } },
              content: { 'application/json': { schema: ref('Participation') } },
            },
            ...authErrors,
            '404': errorResponse('`quest_not_found`.'),
            '409': errorResponse(
              '`quest_not_active`, `quest_cap_reached`, `gas_budget_exhausted`, `wallet_not_ready` (the User must agree to the delegation again on the web) or `attempts_exhausted`.',
            ),
            ...commonErrors,
            '503': {
              ...errorResponse('`temporarily_unavailable`: the wallet provider or chain is not answering. Send the same POST again after `Retry-After`.'),
              headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
            },
          },
        },
      },
      '/participations/{participationId}': {
        get: {
          operationId: 'getParticipation',
          summary: 'Get one participation',
          description: 'Checks the chain again first when the participation is still running.',
          parameters: [{ name: 'participationId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }, ...poppyHeaders],
          security: requiredScope('quests:read'),
          responses: {
            '200': { description: 'The participation.', content: { 'application/json': { schema: ref('Participation') } } },
            ...authErrors,
            '404': errorResponse('`participation_not_found`.'),
            ...commonErrors,
          },
        },
      },
      '/me/participations': {
        get: {
          operationId: 'listMyParticipations',
          summary: 'My participations',
          description: 'Newest first, 20 per page. Pass `next_cursor` back as `cursor` for the next page.',
          parameters: [
            { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['requested', 'submitted', 'confirmed', 'failed'] } },
            { name: 'cursor', in: 'query', required: false, schema: { type: 'string' } },
            ...poppyHeaders,
          ],
          security: requiredScope('quests:read'),
          responses: {
            '200': { description: 'Participations.', content: { 'application/json': { schema: ref('ParticipationList') } } },
            ...authErrors,
            ...commonErrors,
          },
        },
      },
      '/me': {
        get: {
          operationId: 'getMe',
          summary: 'My wallet, points and referral',
          description: 'The signed-in User\'s wallet address, point balance and referral code with a ready-made prompt.',
          parameters: poppyHeaders,
          security: requiredScope('profile:read'),
          responses: {
            '200': { description: 'The account.', content: { 'application/json': { schema: ref('Me') } } },
            ...authErrors,
            ...commonErrors,
          },
        },
      },
      '/me/points': {
        get: {
          operationId: 'listMyPoints',
          summary: 'My point history',
          description: 'Every change to the point balance with its reason, newest first, 20 per page. Pass `next_cursor` back as `cursor` for the next page.',
          parameters: [{ name: 'cursor', in: 'query', required: false, schema: { type: 'string' } }, ...poppyHeaders],
          security: requiredScope('profile:read'),
          responses: {
            '200': { description: 'Point history.', content: { 'application/json': { schema: ref('PointsHistory') } } },
            ...authErrors,
            ...commonErrors,
          },
        },
      },
      '/me/referrer': {
        put: {
          operationId: 'setReferrer',
          summary: 'Apply a friend\'s referral code',
          description: [
            'Once per account, within 24 hours of sign-up and before the User joins any quest other than sign-up.',
            'The referrer gets the referral reward when the User completes their first quest.',
            'An account made again after deleting one with the same Google account cannot be referred.',
          ].join(' '),
          parameters: poppyHeaders,
          security: requiredScope('profile:write'),
          requestBody: { required: true, content: { 'application/json': { schema: ref('SetReferrer') } } },
          responses: {
            '200': {
              description: 'Applied.',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { referred: { type: 'boolean', const: true } }, required: ['referred'], additionalProperties: false },
                },
              },
            },
            ...authErrors,
            '404': errorResponse('`referral_code_not_found`.'),
            '409': errorResponse('`referral_not_allowed`: already referred, too late, own code, or a rejoined account.'),
            ...commonErrors,
          },
        },
      },
      '/wallet/balances': {
        get: {
          operationId: 'getWalletBalances',
          summary: 'My wallet balances',
          description: [
            'Balances of the signed-in User\'s agent-quest wallet on the supported networks: native coins, listed tokens and the agent-quest badge.',
            'Networks with `testnet: true` are test networks, and their assets have no monetary value.',
            'An asset that could not be read is listed in `unavailable`, not shown as zero. Read only: nothing here moves assets.',
          ].join(' '),
          parameters: [
            {
              name: 'chain',
              in: 'query',
              required: false,
              description: 'Chain key. Repeat it for several chains. All supported chains when left out.',
              schema: { type: 'array', items: { type: 'string', enum: CHAINS.map((c) => c.key) } },
              style: 'form',
              explode: true,
            },
            ...poppyHeaders,
          ],
          security: requiredScope('wallet:read'),
          responses: {
            '200': { description: 'The balances.', content: { 'application/json': { schema: ref('WalletBalances') } } },
            ...authErrors,
            ...commonErrors,
            '503': {
              ...errorResponse('`temporarily_unavailable`: no balance could be read. Try again after `Retry-After`.'),
              headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
            },
          },
        },
      },
      '/leaderboard': {
        get: {
          operationId: 'getLeaderboard',
          summary: 'Leaderboard',
          description:
            'Top 100 by points, shown by pseudonymous handle only. Ties go to whoever reached the score first. With a `profile:read` token, `me` has the caller\'s own place.',
          parameters: poppyHeaders,
          security: optionalScope('profile:read'),
          responses: {
            '200': { description: 'The leaderboard.', content: { 'application/json': { schema: ref('Leaderboard') } } },
            ...authErrors,
            ...commonErrors,
          },
        },
      },
    },
    components: {
      schemas: components(),
      securitySchemes: {
        poppyOAuth: {
          type: 'oauth2',
          description: 'Direct Sign-In (Personal Agent Protocol 1.0 §4): private_key_jwt client authentication, PKCE S256.',
          flows: {
            authorizationCode: {
              authorizationUrl: `${new URL(publicOrigin).origin}/oauth/authorize`,
              tokenUrl: `${new URL(publicOrigin).origin}/oauth/token`,
              refreshUrl: `${new URL(publicOrigin).origin}/oauth/token`,
              scopes: SCOPE_DESCRIPTIONS,
            },
          },
        },
        deviceToken: {
          type: 'http',
          scheme: 'bearer',
          description: 'For agents that do not support Poppy: the token from `/device/token` (RFC 8628 device flow). No other header is needed.',
        },
      },
      parameters: {
        PoppySession: {
          name: 'Poppy-Session',
          in: 'header',
          required: false,
          description: 'Session JWT (Personal Agent Protocol 1.0 §5.2). Required on endpoints that use Session claims, except with a device token, which must be sent without it.',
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
