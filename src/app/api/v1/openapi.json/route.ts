import { buildOpenApi } from '@/server/api/openapi'
import { publicOrigin } from '@/server/config/public'

export function GET() {
  return Response.json(buildOpenApi(publicOrigin()), { headers: { 'Cache-Control': 'public, max-age=300' } })
}
