import 'server-only'

import { CHAINS } from '../../../config/chains'
import { tokensOn } from '../../../config/tokens'

import type { Dictionary } from '@/i18n/dictionary'
import type { Locale } from '@/i18n/locales'
import type { Account } from '@/server/accounts/service'
import { appDeps } from '@/server/context'
import { createLogger } from '@/server/log'
import type { WalletBalancesResult } from '@/server/wallet/balances'

const log = createLogger('wallet')

async function readBalances(account: Account): Promise<WalletBalancesResult | null> {
  try {
    return await appDeps().balances.read({
      channel: 'web',
      accountId: account.id,
      walletId: account.walletId,
      walletAddress: account.walletAddress,
    })
  } catch (err) {
    // Over the read limit, or the limiter's database is down: the rest of the page still works.
    log.warn('balances not shown', { error: err })
    return null
  }
}

/** Balances by chain (design §18.6). What could not be read says so; it never looks like 0. */
export async function WalletBalances({ account, lang, dict }: { account: Account; lang: Locale; dict: Dictionary }) {
  const result = await readBalances(account)
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Seoul' })
  return (
    <>
      {CHAINS.map((chain) => (
        <div key={chain.key} className="mt-4">
          <h3 className="text-sm">
            <strong>{chain.name}</strong>
            {chain.testnet && <span className="text-zinc-500"> · {dict.me.testnet}</span>}
          </h3>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
            {tokensOn(chain.key).map((token) => {
              const b = result?.balances.find((x) => x.chain.key === chain.key && x.token.symbol === token.symbol)
              return (
                <div
                  key={token.symbol}
                  className="contents"
                  data-balance-chain={chain.key}
                  data-balance-symbol={token.symbol}
                  data-balance-amount={b?.amount}
                >
                  <dt className="text-zinc-500">{token.symbol}</dt>
                  <dd className={b ? 'font-mono' : 'text-zinc-500'}>{b ? b.amount : dict.me.balanceUnavailable}</dd>
                </div>
              )
            })}
          </dl>
        </div>
      ))}
      <p className="mt-3 text-sm text-zinc-500">
        {dict.me.balancesNote}
        {result?.fetchedAt != null && ` ${dict.me.balancesAt}: ${date.format(new Date(result.fetchedAt * 1000))}`}
      </p>
    </>
  )
}
