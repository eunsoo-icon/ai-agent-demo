// Message keys for what sign-up and consent can fail with. Types only: the client imports this.

export type WebActionError = 'signInFirst' | 'expired' | 'walletNotReady' | 'delegationRequired' | 'rateLimited' | 'incomplete' | 'failed'
