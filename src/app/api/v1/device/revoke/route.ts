import { appDeps } from '@/server/context'
import { handleDeviceRevoke } from '@/server/oauth/device'
import { withOAuthErrors } from '@/server/oauth/errors'

// Device sign-in for agents without Poppy (design §18.7.2).
export const POST = withOAuthErrors((request: Request) => handleDeviceRevoke(request, appDeps()))
