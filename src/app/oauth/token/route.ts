import { appDeps } from '@/server/context'
import { withOAuthErrors } from '@/server/oauth/errors'
import { handleToken } from '@/server/oauth/token'

export const POST = withOAuthErrors((request: Request) => handleToken(request, appDeps()))
