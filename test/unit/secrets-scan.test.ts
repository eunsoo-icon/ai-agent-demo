import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { parseEnv } from 'node:util'

import { describe, expect, it } from 'vitest'

// T-03-a (NFR-SEC-03, design §11.1): no private key or secret in the repository. Scans every file
// git would commit (tracked, plus untracked files that are not ignored). Findings name the file and
// the kind of secret, never the value.

/** Test-only keys live here, named so (e.g. test-signer.pem). None exist yet. */
const FIXTURE_DIR = 'test/fixtures/'
/** Broadcast records hold transaction and block hashes, which are 64 hex digits but not keys. */
const HASH_RECORDS = /^contracts\/broadcast\//

// Built from parts so this file does not match itself.
const PATTERNS: [string, RegExp][] = [
  ['PEM private key', new RegExp(['-----BEGIN ', '(?:[A-Z]+ )?', 'PRIVATE KEY-----'].join(''))],
  ['P-256 PKCS#8 private key', new RegExp(['MIGHAgEAMBMG', 'ByqGSM49AgEG'].join(''))],
  ['Privy app secret', new RegExp(['privy_app', '_secret_', '[A-Za-z0-9]{16,}'].join(''))],
  ['64-hex private key', /(?<![0-9a-zA-Z_])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-zA-Z_])/],
]

export function scanText(path: string, text: string): string[] {
  if (path.startsWith(FIXTURE_DIR)) return []
  const found: string[] = []
  for (const [kind, re] of PATTERNS) {
    if (kind === '64-hex private key' && HASH_RECORDS.test(path)) continue
    if (re.test(text)) found.push(`${path}: ${kind}`)
  }
  return found
}

function committableFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
  return out
    .split('\0')
    .filter(Boolean)
    .filter((p) => existsSync(p) && statSync(p).isFile() && statSync(p).size < 2_000_000)
}

function readText(path: string): string | null {
  const buf = readFileSync(path)
  return buf.includes(0) ? null : buf.toString('utf8')
}

/** Values in .env.local that are secrets: long enough to be unique, and not public by name. */
function localSecrets(): { name: string; value: string }[] {
  if (!existsSync('.env.local')) return []
  const env = parseEnv(readFileSync('.env.local', 'utf8'))
  return Object.entries(env)
    .filter(([k, v]) => /SECRET|PRIVATE|_KEY|KEYS|TOKEN|PASSWORD|DATABASE_URL/.test(k) && !/PUBLIC/.test(k) && v && v.length >= 16)
    .map(([name, value]) => ({ name, value: value! }))
}

describe('repository secret scan (T-03-a)', () => {
  it('finds each kind of secret, and skips fixtures and hash records', () => {
    const hex = randomBytes(32).toString('hex')
    expect(scanText('src/a.ts', `const k = '0x${hex}'`)).toEqual(['src/a.ts: 64-hex private key'])
    expect(scanText('src/a.ts', `KEY=${hex}\n`)).toEqual(['src/a.ts: 64-hex private key'])
    expect(scanText('docs/a.md', ['-----BEGIN ', 'EC PRIVATE KEY-----'].join(''))).toEqual(['docs/a.md: PEM private key'])
    expect(scanText('docs/a.md', ['-----BEGIN ', 'PRIVATE KEY-----'].join(''))).toEqual(['docs/a.md: PEM private key'])
    expect(scanText('a.json', `"k":"${['MIGHAgEAMBMG', 'ByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg'].join('')}"`)).toEqual(['a.json: P-256 PKCS#8 private key'])
    expect(scanText('a.ts', ['privy_app', '_secret_', 'x'.repeat(30)].join(''))).toEqual(['a.ts: Privy app secret'])

    expect(scanText(`${FIXTURE_DIR}test-key.pem`, ['-----BEGIN ', 'PRIVATE KEY-----'].join(''))).toEqual([])
    expect(scanText('contracts/broadcast/Deploy.s.sol/84532/run-latest.json', `"hash":"0x${hex}"`)).toEqual([])
    // Not 64 hex digits on their own: addresses, longer hex, identifiers.
    expect(scanText('a.ts', `0x${hex.slice(0, 40)} 0x${hex}${hex} id_${hex}`)).toEqual([])
  })

  it('no committable file holds a private key or secret', () => {
    const files = committableFiles()
    expect(files.length).toBeGreaterThan(100)
    const found = files.flatMap((p) => {
      const text = readText(p)
      return text === null ? [] : scanText(p, text)
    })
    expect(found).toEqual([])
  })

  it('no committable file holds a value from .env.local', () => {
    const secrets = localSecrets()
    const files = committableFiles()
    const found: string[] = []
    for (const p of files) {
      if (p === '.env.example') continue
      const text = readText(p)
      if (text === null) continue
      for (const s of secrets) if (text.includes(s.value)) found.push(`${p}: value of ${s.name}`)
    }
    expect(found).toEqual([])
  })
})
