import 'server-only'

import { createHmac, timingSafeEqual } from 'node:crypto'

import { eq } from 'drizzle-orm'

import { participations, webhookEvents } from '@/server/db/schema'
import { createLogger } from '@/server/log'
import { reconcileParticipation, type ExecutionDeps } from '@/server/quests/reconcile'

// POST /api/webhooks/privy (design §6.5 path 2, §10.5, T-05-e). The body is only a signal: we look
// the participation up by reference_id and judge it from fresh provider and chain reads.

const log = createLogger('webhook')

/** svix accepts a timestamp within 5 minutes either way (design §11.3). */
export const WEBHOOK_TOLERANCE_SEC = 300

export type SvixCheck = { ok: true; id: string } | { ok: false; reason: string }

/** Standard Webhooks / svix signature: HMAC-SHA256(secret, `${id}.${timestamp}.${body}`), base64. */
export function verifySvixSignature(secret: string, headers: Headers, body: string, nowSec: number): SvixCheck {
  const id = headers.get('svix-id')
  const ts = headers.get('svix-timestamp')
  const sigs = headers.get('svix-signature')
  if (!id || !ts || !sigs) return { ok: false, reason: 'missing svix headers' }
  if (!/^\d+$/.test(ts) || Math.abs(nowSec - Number(ts)) > WEBHOOK_TOLERANCE_SEC) return { ok: false, reason: 'timestamp outside tolerance' }
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest()
  const match = sigs.split(' ').some((entry) => {
    const [version, value] = entry.split(',')
    if (version !== 'v1' || !value) return false
    const given = Buffer.from(value, 'base64')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
  return match ? { ok: true, id } : { ok: false, reason: 'signature mismatch' }
}

const REFERENCE = /^([0-9a-f-]{36}):(\d)$/

/** Finds reference_id wherever the event carries it. */
function referenceOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const o = body as Record<string, unknown>
  for (const v of [o.reference_id, (o.data as Record<string, unknown> | undefined)?.reference_id, (o.transaction as Record<string, unknown> | undefined)?.reference_id]) {
    if (typeof v === 'string') return v
  }
  return null
}

export interface WebhookDeps extends ExecutionDeps {
  webhookSecret: string | undefined
}

export async function handlePrivyWebhook(request: Request, deps: WebhookDeps): Promise<Response> {
  if (!deps.webhookSecret) return new Response(null, { status: 404 })
  const body = await request.text()
  const check = verifySvixSignature(deps.webhookSecret, request.headers, body, deps.now())
  if (!check.ok) {
    log.warn('webhook rejected', { reason: check.reason })
    return new Response(null, { status: 401 })
  }
  const fresh = await deps.db
    .insert(webhookEvents)
    .values({ eventId: check.id, receivedAt: new Date(deps.now() * 1000) })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.eventId })
  if (fresh.length === 0) return Response.json({ ok: true, duplicate: true })

  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return Response.json({ ok: true, ignored: 'not json' })
  }
  const m = REFERENCE.exec(referenceOf(parsed) ?? '')
  if (!m) return Response.json({ ok: true, ignored: 'no participation reference' })
  const [p] = await deps.db.select().from(participations).where(eq(participations.id, m[1])).limit(1)
  // An event for an earlier attempt says nothing about the current one (design §6.5 path 2).
  if (!p || p.attempt !== Number(m[2])) return Response.json({ ok: true, ignored: 'unknown or old attempt' })
  await reconcileParticipation(deps, p.id)
  return Response.json({ ok: true })
}
