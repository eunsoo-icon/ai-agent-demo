import { ApiError } from './errors'

// Request bodies as JSON objects (design §11.5 "JSON 의 중복 멤버는 거부한다"). JSON.parse keeps the
// last of two equal member names silently; a body where an earlier value would win elsewhere is
// refused instead.

export const MAX_JSON_BODY_BYTES = 4_096

/** Throws when any object in `text` names the same member twice. Assumes `text` is valid JSON. */
export function assertNoDuplicateMembers(text: string): void {
  const stack: Array<Set<string> | null> = []
  let expectKey = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      let j = i + 1
      let raw = ''
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '\\') {
          raw += text.slice(j, j + 2)
          j += 2
        } else raw += text[j++]
      }
      const top = stack[stack.length - 1]
      if (expectKey && top) {
        const key = JSON.parse(`"${raw}"`) as string
        if (top.has(key)) throw new ApiError('invalid_request', `duplicate member "${key.slice(0, 40)}" in the JSON body`)
        top.add(key)
        expectKey = false
      }
      i = j
    } else if (ch === '{') {
      stack.push(new Set())
      expectKey = true
    } else if (ch === '[') {
      stack.push(null)
    } else if (ch === '}' || ch === ']') {
      stack.pop()
    } else if (ch === ',') {
      expectKey = stack[stack.length - 1] instanceof Set
    }
  }
}

/** Reads a JSON object body: size-limited, valid JSON, an object, no duplicate members. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text()
  if (Buffer.byteLength(text) > MAX_JSON_BODY_BYTES) throw new ApiError('invalid_request', 'the request body is too large')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new ApiError('invalid_request', 'the request body must be a JSON object')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('invalid_request', 'the request body must be a JSON object')
  assertNoDuplicateMembers(text)
  return body as Record<string, unknown>
}
