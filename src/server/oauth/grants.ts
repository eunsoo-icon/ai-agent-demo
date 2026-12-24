import 'server-only'

import { and, asc, eq, isNull } from 'drizzle-orm'

import { recordAudit } from '@/server/audit/audit'
import type { Db } from '@/server/db/client'
import { oauthGrants, poppyClients } from '@/server/db/schema'
import { createLogger } from '@/server/log'

import { isScope, sortScopes, type Scope } from './scopes'
import { activeGrantIds, revokeGrant } from './tokens'

// Connected agents for the web (FR-ACC-04, UC-06; design §8.1 /me/agents): one row per agent, and
// disconnect revokes every active grant of that agent (spec §5.5: its refresh tokens stop working).
// Device connections are listed separately (device.ts).

const log = createLogger('oauth')

export interface ConnectedAgent {
  clientId: string
  clientDomain: string
  clientName: string | null
  scopes: Scope[]
  connectedAt: Date
  lastUsedAt: Date | null
}

export async function listConnectedAgents(db: Db, accountId: string): Promise<ConnectedAgent[]> {
  const rows = await db
    .select({
      clientId: oauthGrants.clientId,
      scopes: oauthGrants.scopes,
      createdAt: oauthGrants.createdAt,
      lastUsedAt: oauthGrants.lastUsedAt,
      clientName: poppyClients.displayName,
    })
    .from(oauthGrants)
    .leftJoin(poppyClients, eq(poppyClients.clientId, oauthGrants.clientId))
    .where(and(eq(oauthGrants.accountId, accountId), eq(oauthGrants.kind, 'poppy'), isNull(oauthGrants.revokedAt)))
    .orderBy(asc(oauthGrants.createdAt))
  const byClient = new Map<string, ConnectedAgent>()
  for (const r of rows) {
    const cur = byClient.get(r.clientId)
    const scopes = r.scopes.filter(isScope)
    if (!cur) {
      byClient.set(r.clientId, {
        clientId: r.clientId,
        clientDomain: new URL(r.clientId).host,
        clientName: r.clientName,
        scopes: sortScopes(scopes),
        connectedAt: r.createdAt,
        lastUsedAt: r.lastUsedAt,
      })
      continue
    }
    cur.scopes = sortScopes([...new Set([...cur.scopes, ...scopes])])
    if (r.lastUsedAt && (!cur.lastUsedAt || r.lastUsedAt > cur.lastUsedAt)) cur.lastUsedAt = r.lastUsedAt
  }
  return [...byClient.values()]
}

/** Revokes every active grant this account gave the agent. Returns how many were revoked. */
export async function disconnectAgent(
  db: Db,
  account: { id: string; subjectId: string },
  clientId: string,
  now: Date,
): Promise<number> {
  const revoked = await db.transaction(async (tx) => {
    let n = 0
    for (const id of await activeGrantIds(tx, account.id, clientId)) {
      if (await revokeGrant(tx, id, 'user_disconnected', now, { type: 'user', id: account.id })) n++
    }
    if (n > 0) {
      await recordAudit(tx, {
        type: 'agent.disconnected',
        subjectId: account.subjectId,
        actor: { type: 'user', id: account.id },
        target: { type: 'client', id: clientId },
        metadata: { grants: n },
        at: now,
      })
    }
    return n
  })
  if (revoked > 0) log.info('agent disconnected', { client: clientId, grants: revoked })
  return revoked
}
