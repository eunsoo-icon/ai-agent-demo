import { publicOrigin } from '@/server/config/public'
import { handlePoppyJson } from '@/server/poppy/discovery'

export function GET(request: Request) {
  return handlePoppyJson(request, publicOrigin())
}
