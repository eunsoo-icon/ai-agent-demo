import { publicOrigin } from '@/server/config/public'
import { handleAuthorizationServer } from '@/server/poppy/discovery'

export function GET(request: Request) {
  return handleAuthorizationServer(request, publicOrigin())
}
