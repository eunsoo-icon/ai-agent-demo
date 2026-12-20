import { PoppyError, poppyErrorResponse } from '@/lib/poppy/errors'
import { readPoppySession } from '@/lib/poppy/request'
import { QUESTS } from '@/lib/quests'

export async function GET(request: Request) {
  try {
    // Verified so a bad agent signature fails loudly; the list itself is the same for everyone.
    await readPoppySession(request)
  } catch (err) {
    if (err instanceof PoppyError) return poppyErrorResponse(err)
    throw err
  }
  return Response.json({ quests: QUESTS }, { headers: { 'Cache-Control': 'no-store' } })
}
