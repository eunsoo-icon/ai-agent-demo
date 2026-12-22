// Operator quest definitions (design §6.1, FR-OPS-01). `pnpm quests:sync` writes them to the DB.
//
// Reward values: Q-08, decided 2026-12-21 (sized for about 1,000 completions per quest; points rank
// only and have no money value). All four opened on 2026-12-22 for the first demo, after the Privy
// app moved to TEE execution (new app).

export type QuestKindDef = 'signup' | 'onchain' | 'referral'
export type QuestStatusDef = 'draft' | 'active' | 'paused' | 'ended'
export type TemplateId = 'badge-mint-v1' | 'mock-dex-swap-v1'

export interface QuestDefinition {
  id: string
  kind: QuestKindDef
  status: QuestStatusDef
  startsAt: string
  endsAt: string | null
  rewardPoints: number
  rewardCapPoints: number
  /** Required exactly for on-chain quests (design §6.2). */
  template: TemplateId | null
  /** Wei, decimal string. */
  gasBudgetWei: string
  title: { ko: string; en: string }
  description: { ko: string; en: string }
  partner?: { name: string; mock: boolean }
  referral?: { maxRewardedPerReferrer: number }
}

const START = '2026-12-22T00:00:00+09:00'

export const QUESTS: QuestDefinition[] = [
  {
    id: 'signup',
    kind: 'signup',
    status: 'active',
    startsAt: START,
    endsAt: null,
    rewardPoints: 50,
    rewardCapPoints: 50_000,
    template: null,
    gasBudgetWei: '0',
    title: { ko: '가입하고 지갑 만들기', en: 'Sign up and get a wallet' },
    description: {
      ko: 'Google 로그인을 한 번 하면 테스트넷 지갑이 만들어집니다.',
      en: 'Sign in with Google once. A testnet wallet is created for you.',
    },
  },
  {
    id: 'mint-badge',
    kind: 'onchain',
    status: 'active',
    startsAt: START,
    endsAt: null,
    rewardPoints: 100,
    rewardCapPoints: 100_000,
    template: 'badge-mint-v1',
    gasBudgetWei: '10000000000000000', // 0.01 ETH
    title: { ko: 'agent-quest 배지 받기', en: 'Mint the agent-quest badge' },
    description: {
      ko: 'Base Sepolia 테스트넷에서 무료 배지 NFT 를 받습니다. 가스비는 서비스가 냅니다.',
      en: 'Mint a free badge NFT on the Base Sepolia testnet. Gas is paid by the service.',
    },
  },
  {
    id: 'mock-swap',
    kind: 'onchain',
    status: 'active',
    startsAt: START,
    endsAt: null,
    rewardPoints: 150,
    rewardCapPoints: 150_000,
    template: 'mock-dex-swap-v1',
    gasBudgetWei: '10000000000000000', // 0.01 ETH
    partner: { name: 'Mock Partner DEX', mock: true },
    title: { ko: '모의 파트너 DEX 에서 스왑하기', en: 'Swap on the mock partner DEX' },
    description: {
      ko: 'Base Sepolia 테스트넷의 모의 DEX 에서 스왑을 한 번 합니다. 실제 자산은 움직이지 않고, 가스비는 서비스가 냅니다.',
      en: 'Make one swap on a mock DEX on the Base Sepolia testnet. No real assets move, and gas is paid by the service.',
    },
  },
  {
    id: 'referral',
    kind: 'referral',
    status: 'active',
    startsAt: START,
    endsAt: null,
    rewardPoints: 100,
    rewardCapPoints: 50_000,
    template: null,
    gasBudgetWei: '0',
    referral: { maxRewardedPerReferrer: 10 },
    title: { ko: '친구 초대하기', en: 'Invite a friend' },
    description: {
      ko: '추천 프롬프트를 공유하세요. 친구의 에이전트가 가입하고 가입 외 퀘스트를 처음 완료하면 포인트를 받습니다.',
      en: "Share your referral prompt. You get points when a friend's agent signs up and completes its first quest other than sign-up.",
    },
  },
]
