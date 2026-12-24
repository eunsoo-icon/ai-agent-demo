// Local run: node test/live/device-flow/local.mjs [port]
import { createServer } from 'node:http'

import { consoleLog, createApp, memoryStore } from './app.mjs'

const port = Number(process.argv[2] ?? 4180)
const now = () => Math.floor(Date.now() / 1000)
const origin = `http://localhost:${port}`
const handle = createApp({ store: memoryStore(now), now, log: consoleLog })

createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  const r = await handle(new Request(origin + req.url, { method: req.method, headers: req.headers, body: hasBody ? Buffer.concat(chunks) : undefined }), origin)
  res.writeHead(r.status, Object.fromEntries(r.headers))
  res.end(Buffer.from(await r.arrayBuffer()))
}).listen(port, '127.0.0.1', () => console.log(`[device-test] listening on ${origin}`))
