// Local run after `pnpm build`: TEST_PRIVY_APP_ID=… TEST_PRIVY_APP_SECRET=… node local.mjs [port]
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createFromEnv } from './deps.mjs'

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }

export function serve(handle, port, dist = fileURLToPath(new URL('./dist', import.meta.url))) {
  return createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    let r
    if (req.url.startsWith('/api/')) {
      r = await handle(new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }))
    } else {
      const path = normalize(new URL(req.url, 'http://localhost').pathname)
      const file = join(dist, path === '/' ? 'index.html' : path)
      r = await readFile(file).then((b) => new Response(b, { headers: { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' } }), () => new Response('Not Found', { status: 404 }))
    }
    res.writeHead(r.status, Object.fromEntries(r.headers))
    res.end(Buffer.from(await r.arrayBuffer()))
  }).listen(port, '127.0.0.1', () => console.log(`[user-sign-test] http://localhost:${port}`))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) serve(createFromEnv(process.env), Number(process.argv[2] ?? 4181))
