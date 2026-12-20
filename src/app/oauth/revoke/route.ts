import { appDeps } from '@/server/context'
import { withOAuthErrors } from '@/server/oauth/errors'
import { handleRevoke } from '@/server/oauth/token'

export const POST = withOAuthErrors((request: Request) => handleRevoke(request, appDeps()))
