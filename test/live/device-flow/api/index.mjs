// Vercel entry. State lives in the Runtime Cache (per region, no database to set up).
import { getCache } from '@vercel/functions'

import { consoleLog, createApp } from '../app.mjs'

const cache = getCache({ namespace: 'device-flow-test' })
const store = {
  get: async (k) => (await cache.get(k)) ?? null,
  set: (k, v, ttl) => cache.set(k, v, { ttl }),
}
const handle = createApp({ store, now: () => Math.floor(Date.now() / 1000), log: consoleLog })
const origin = `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`

export default { fetch: (request) => handle(request, origin) }
