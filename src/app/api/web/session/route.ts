import { handleCreateWebSession, handleDeleteWebSession } from '@/server/auth/sessionRoute'
import { appDeps } from '@/server/context'
import { withErrors } from '@/server/http/errors'

export const POST = withErrors((request: Request) => handleCreateWebSession(request, appDeps()))
export const DELETE = withErrors((request: Request) => handleDeleteWebSession(request, appDeps()))
