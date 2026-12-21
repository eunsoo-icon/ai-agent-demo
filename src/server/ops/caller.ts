import 'server-only'

// Who made an agent API request, noted by the Poppy request check once the Session (and token, if
// any) verified, and read by the usage counter after the response (FR-OPS-02, design §12.3).

export interface Caller {
  clientId: string
  accountId: string | null
}

const callers = new WeakMap<Request, Caller>()

export function noteCaller(request: Request, clientId: string, accountId: string | null): void {
  callers.set(request, { clientId, accountId })
}

export function callerOf(request: Request): Caller | undefined {
  return callers.get(request)
}
