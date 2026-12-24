import { createFromEnv } from '../deps.mjs'

let handle
export default { fetch: (request) => (handle ??= createFromEnv(process.env))(request) }
