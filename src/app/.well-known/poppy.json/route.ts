import { buildPoppyJson } from '@/lib/poppy/discovery'

export function GET() {
  return Response.json(buildPoppyJson(), {
    headers: { 'Cache-Control': 'public, max-age=300' },
  })
}
