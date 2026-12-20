import { publicOrigin } from '@/server/config/public'
import { handleProtectedResource } from '@/server/poppy/discovery'

export function GET(request: Request) {
  return handleProtectedResource(request, publicOrigin())
}
