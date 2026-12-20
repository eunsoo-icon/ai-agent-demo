// Public origin agents use to reach this service, e.g. https://quest.example (no trailing slash).
export const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN ?? 'http://localhost:3000').replace(/\/$/, '')

// Poppy company identifier. With no OAuth issuer it is https://{domain}, lowercase, no trailing slash.
export const COMPANY_ID = new URL(PUBLIC_ORIGIN).origin.toLowerCase()

export const SERVICE_NAME = 'agent-quest'
