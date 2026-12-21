import path from 'node:path'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

// T-01-c (NFR-SEC-01, design §6.2): only the executor asks a wallet to sign or send. The rule lives
// in eslint.config.mjs; these cases prove it fires where it should and only there.

const root = path.resolve(__dirname, '../../..')
const eslint = new ESLint({ cwd: root })

async function wallRuleErrors(file: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) })
  return result.messages
    .filter((m) => m.ruleId === 'no-restricted-syntax' || m.ruleId === 'no-restricted-imports')
    .map((m) => m.message)
}

const CALLS = [
  'export async function f(c: any) { return c.wallets().ethereum().sendTransaction("w", {}) }',
  'export async function f(c: any) { return c.wallets().rpc("w", {}) }',
  'export async function f(w: any) { return w.signMessage("hi") }',
  'export async function f(w: any) { return w.signTypedData({}) }',
  'export async function f(w: any) { return w.sendRawTransaction({}) }',
  'export async function f(w: any) { return w["signTransaction"]({}) }',
]

describe('wallet RPC stays inside the executor (T-01-c)', () => {
  it.each(CALLS)('refuses %s outside the executor', async (code) => {
    for (const file of ['src/server/quests/reconcile.ts', 'src/app/api/v1/x/route.ts', 'src/components/x.tsx']) {
      expect((await wallRuleErrors(file, code)).join('\n')).toContain('executor.ts only')
    }
  })

  it('allows the same calls in the executors', async () => {
    for (const file of ['src/server/chain/executor.ts', 'src/server/chain/anvilExecutor.ts']) {
      expect(await wallRuleErrors(file, CALLS[0])).toEqual([])
    }
  })

  it('refuses a local signing key anywhere under src', async () => {
    const code = 'import { privateKeyToAccount } from "viem/accounts"\nexport const a = privateKeyToAccount("0x01")'
    expect((await wallRuleErrors('src/server/wallet/x.ts', code)).join('\n')).toContain('never holds a wallet key')
  })

  it('leaves reads alone', async () => {
    const code = 'export async function f(c: any) { return [c.wallets().get("w"), c.transactions().get("t"), c.getTransactionReceipt({})] }'
    expect(await wallRuleErrors('src/server/quests/reconcile.ts', code)).toEqual([])
  })
})
