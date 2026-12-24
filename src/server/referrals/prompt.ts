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

/** For agents that do not look for Poppy: names the API description and device sign-in (design §18.7.7). */
export function devicePrompt(lang: 'ko' | 'en', origin: string): string {
  return lang === 'ko'
    ? `${origin}/api/v1/openapi.json 을 읽고 device sign-in 으로 내 agent-quest 계정에 연결해서, 내 지갑 잔고와 참여할 수 있는 퀘스트를 알려 줘. 받은 토큰은 만료될 때까지 비밀 보관소에 저장하고 다시 써 줘.`
    : `Read ${origin}/api/v1/openapi.json, connect to my agent-quest account with device sign-in, and tell me my wallet balances and the quests I can join. Keep the token in your secret store until it expires and reuse it.`
}
