// Referral prompt the User hands to a friend's agent (FR-REF-01, design §7.2). NFR-MKT-01: points
// and rank only, nothing that suggests money. Attribution itself arrives in P5.

export function referralPrompt(lang: 'ko' | 'en', origin: string, code: string): string {
  return lang === 'ko'
    ? `agent-quest(${origin})에 추천 코드 ${code} 로 가입해서 테스트넷 퀘스트를 해 줘. 포인트와 리더보드 순위를 받을 수 있어.`
    : `Sign me up for agent-quest (${origin}) with referral code ${code} and do the testnet quests. I get points and a leaderboard rank.`
}
