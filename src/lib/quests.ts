export type QuestVerification = 'account' | 'onchain' | 'referral'

export interface Quest {
  id: string
  title: string
  description: string
  points: number
  chain: 'base-sepolia' | null
  verification: QuestVerification
  /** P1: listed only. Joining arrives with sign-in (P2) and contracts (P3). */
  available: boolean
}

// MVP quests (docs/design.md §3). Static until the DB lands in P2.
export const QUESTS: Quest[] = [
  {
    id: 'signup',
    title: 'Sign up and create a wallet',
    description: 'Sign in with Google once. A wallet is created for you.',
    points: 100,
    chain: null,
    verification: 'account',
    available: false,
  },
  {
    id: 'mint-badge',
    title: 'Mint the agent-quest badge',
    description: 'Mint a free badge NFT on Base Sepolia. Gas is sponsored.',
    points: 50,
    chain: 'base-sepolia',
    verification: 'onchain',
    available: false,
  },
  {
    id: 'referral',
    title: 'Invite a friend',
    description: "Share your referral prompt. You earn points when a friend's agent signs up with it.",
    points: 200,
    chain: null,
    verification: 'referral',
    available: false,
  },
  {
    id: 'mock-swap',
    title: 'Swap on the partner test DEX',
    description: 'Make one swap on the mock partner DEX on Base Sepolia. Gas is sponsored.',
    points: 50,
    chain: 'base-sepolia',
    verification: 'onchain',
    available: false,
  },
]
