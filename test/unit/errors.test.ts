import { describe, expect, it } from 'vitest'

import { ApiError, errorResponse, withErrors } from '@/server/http/errors'

// Error codes and HTTP statuses (spec §7, §5.3, §3.4; design §3.6, §10.1.3).

describe('errorResponse', () => {
  it.each([
    ['invalid_session', 400],
    ['session_ended', 400],
    ['version_unsupported', 400],
    ['invalid_request', 400],
    ['invalid_token', 401],
    ['insufficient_scope', 403],
    ['quest_not_found', 404],
    ['quest_not_active', 409],
    ['rate_limited', 429],
    ['temporarily_unavailable', 503],
  ] as const)('%s -> %i with a JSON body', async (code, status) => {
    const res = errorResponse(new ApiError(code, 'why'))
    expect(res.status).toBe(status)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: code, error_description: 'why' })
  })

  it('answers a missing token with a bare Bearer challenge naming the scope and metadata', async () => {
    const res = errorResponse(new ApiError('token_required', 'x', { scope: 'quests:execute' }), {
      resourceMetadataUrl: 'https://quest.example/.well-known/oauth-protected-resource',
    })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe(
      'Bearer scope="quests:execute", resource_metadata="https://quest.example/.well-known/oauth-protected-resource"',
    )
    expect(await res.text()).toBe('')
  })

  it('puts invalid_token and insufficient_scope in WWW-Authenticate', () => {
    expect(errorResponse(new ApiError('invalid_token', 'x')).headers.get('www-authenticate')).toBe('Bearer error="invalid_token"')
    expect(
      errorResponse(new ApiError('insufficient_scope', 'x', { scope: 'profile:read' })).headers.get('www-authenticate'),
    ).toBe('Bearer error="insufficient_scope", scope="profile:read"')
  })

  it('does not put Session errors in WWW-Authenticate', () => {
    expect(errorResponse(new ApiError('invalid_session', 'x')).headers.get('www-authenticate')).toBeNull()
  })

  it('sends Retry-After as a whole number of seconds, at least 1', () => {
    expect(errorResponse(new ApiError('rate_limited', 'x', { retryAfterSec: 12.2 })).headers.get('retry-after')).toBe('13')
    expect(errorResponse(new ApiError('rate_limited', 'x', { retryAfterSec: 0 })).headers.get('retry-after')).toBe('1')
  })
})

describe('withErrors', () => {
  it('turns ApiError into its response', async () => {
    const h = withErrors(async () => {
      throw new ApiError('quest_not_found', 'no such quest')
    })
    expect((await h()).status).toBe(404)
  })

  it('hides unexpected errors behind an opaque 500', async () => {
    const h = withErrors(async () => {
      throw new Error('db password=hunter2 leaked')
    })
    const res = await h()
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('hunter2')
  })
})
