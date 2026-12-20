// Poppy 1.0 error codes used by this service (spec §11).
export type PoppyErrorCode = 'invalid_session' | 'version_unsupported'

export class PoppyError extends Error {
  constructor(
    readonly code: PoppyErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'PoppyError'
  }
}

export function poppyErrorResponse(err: PoppyError): Response {
  // The message is for our logs/debugging; agents act on `error`.
  return Response.json(
    { error: err.code, error_description: err.message },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
  )
}
