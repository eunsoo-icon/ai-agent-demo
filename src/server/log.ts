import 'server-only'

// English log lines with a [subsystem] tag and JSON fields (NFR-OPS-02, design §12.3).
// Secrets are masked before anything is written (design §11.5, T-03-c).

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogFields = Record<string, unknown>

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

export const REDACTED = '[redacted]'

// Field names whose values are always secret, whatever they look like.
const SECRET_KEY =
  /^(authorization|cookie|set-cookie|poppy-session|code|device_?code|user_?code|code_verifier|codeverifier)$|(secret|token|password|private_?key|jwk|assertion|session_?jwt)$/i

// Value shapes that are secret wherever they appear: JWT/JWS compact form, bearer/DPoP credentials,
// PEM private key blocks.
const JWT_LIKE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g
const AUTH_SCHEME = /\b(Bearer|DPoP)\s+[A-Za-z0-9._~+/=-]+/gi
// Tokens and device codes this service issues.
const OWN_TOKEN = /\baq_[a-z]{2}_[A-Za-z0-9_-]+/g
const PEM_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g

const MAX_DEPTH = 6

export function maskString(value: string): string {
  return value
    .replace(PEM_BLOCK, REDACTED)
    .replace(AUTH_SCHEME, (_m, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(JWT_LIKE, REDACTED)
    .replace(OWN_TOKEN, REDACTED)
}

/** Returns a copy of `value` that is safe to log. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return maskString(value)
  if (typeof value === 'bigint') return value.toString()
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[truncated]'
  if (value instanceof Error) {
    return { name: value.name, message: maskString(value.message) }
  }
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Headers) {
    return redact(Object.fromEntries(value.entries()), depth + 1)
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY.test(k) ? REDACTED : redact(v, depth + 1)
  }
  return out
}

export type Sink = (level: LogLevel, line: string) => void

const consoleSink: Sink = (level, line) => {
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.info(line)
}

export type LoggerOptions = { level?: LogLevel; sink?: Sink }

export type Logger = Record<LogLevel, (message: string, fields?: LogFields) => void>

function defaultLevel(): LogLevel {
  const v = process.env.LOG_LEVEL
  return v === 'debug' || v === 'info' || v === 'warn' || v === 'error' ? v : 'info'
}

/**
 * `createLogger('poppy').warn('session rejected', { reason: 'jti reused' })` writes
 * `[poppy] session rejected {"reason":"jti reused"}`.
 */
export function createLogger(subsystem: string, options: LoggerOptions = {}): Logger {
  if (!/^[a-z][a-z0-9-]*$/.test(subsystem)) throw new Error(`invalid log subsystem: ${subsystem}`)
  const sink = options.sink ?? consoleSink
  const write = (level: LogLevel, message: string, fields?: LogFields) => {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[options.level ?? defaultLevel()]) return
    let line = `[${subsystem}] ${maskString(message)}`
    if (fields && Object.keys(fields).length > 0) line += ` ${JSON.stringify(redact(fields))}`
    sink(level, line)
  }
  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  }
}
