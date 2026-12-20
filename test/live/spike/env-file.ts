import { existsSync, readFileSync, writeFileSync } from 'node:fs'

// Writes secrets straight into the gitignored env file so they never appear in terminal output.

export const ENV_FILE = '.env.local'

export function loadEnvFile(path = ENV_FILE): void {
  if (existsSync(path)) process.loadEnvFile(path)
}

/** Sets or replaces `KEY=value` lines, keeping everything else (comments, order) as is. */
export function upsertEnv(values: Record<string, string>, path = ENV_FILE): void {
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : []
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`invalid env key ${key}`)
    if (/[\r\n]/.test(value)) throw new Error(`value for ${key} contains a newline`)
    const line = `${key}=${value}`
    const i = lines.findIndex((l) => l.startsWith(`${key}=`))
    if (i >= 0) lines[i] = line
    else {
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, line)
      else lines.push(line)
    }
    process.env[key] = value
  }
  writeFileSync(path, lines.join('\n'), { mode: 0o600 })
}

export function requireEnv(key: string): string {
  const v = process.env[key]
  if (!v) throw new Error(`${key} is not set (run the earlier spike step first)`)
  return v
}
