// Referral prompt the User hands to a friend's agent (FR-REF-01, design §7.2). NFR-MKT-01: points
// and rank only, nothing that suggests money.

export function referralPrompt(lang: 'ko' | 'en', origin: string, code: string): string {
  return lang === 'ko'
    ? `agent-quest(${origin})에 추천 코드 ${code} 로 가입해서 테스트넷 퀘스트를 해 줘. 포인트와 리더보드 순위를 받을 수 있어.`
    : `Sign me up for agent-quest (${origin}) with referral code ${code} and do the testnet quests. I get points and a leaderboard rank.`
}

/** Web referral link (design §7.2 path 3): /r/{code} stores the code in a cookie for sign-up. */
export function referralUrl(origin: string, code: string): string {
  return `${origin}/r/${code}`
}

/** The line a visitor gives their own agent to start (design §8.1 home). */
export function startPrompt(lang: 'ko' | 'en', origin: string): string {
  return lang === 'ko'
    ? `agent-quest(${origin})에 가입해서 테스트넷 퀘스트를 해 줘.`
    : `Sign me up for agent-quest (${origin}) and do the testnet quests.`
}
