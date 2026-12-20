import 'server-only'

import { createHash, randomBytes } from 'node:crypto'

/** Unguessable token: `bytes` random bytes, base64url, with an optional readable prefix. */
export function randomToken(bytes = 32, prefix = ''): string {
  return prefix + randomBytes(bytes).toString('base64url')
}

/** Tokens, codes and session ids are stored only as this hash (design K-04, §4.2). */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('base64url')
}

// Crockford Base32 without I, L, O, U (design §7.2).
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function randomCrockford(length: number): string {
  const bytes = randomBytes(length)
  let out = ''
  for (let i = 0; i < length; i++) out += CROCKFORD[bytes[i] & 31]
  return out
}
