import { describe, expect, it } from 'vitest'

import { markSignInRequested, shouldStartWebSession, takeSignInRequest } from '@/components/auth/signInIntent'

function memoryStorage() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  }
}

describe('sign-in intent', () => {
  it('outlives a page load in the same tab and is used once', () => {
    const tab = memoryStorage()
    markSignInRequested(tab) // before leaving for Google
    // the page reloads after Google; only the tab storage is left
    expect(takeSignInRequest(tab)).toBe(true)
    expect(takeSignInRequest(tab)).toBe(false)
  })

  it('is absent when the page did not ask', () => {
    expect(takeSignInRequest(memoryStorage())).toBe(false)
  })

  it('treats broken or missing storage as "not asked"', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    }
    expect(() => markSignInRequested(broken)).not.toThrow()
    expect(takeSignInRequest(broken)).toBe(false)
    expect(takeSignInRequest(null)).toBe(false)
  })

  it('starts a web session for a login that finished just now, even without the mark', () => {
    expect(shouldStartWebSession(false, false)).toBe(true)
    expect(shouldStartWebSession(true, false)).toBe(true)
  })

  it('starts one for a restored Privy login only when this tab asked', () => {
    expect(shouldStartWebSession(true, true)).toBe(true)
    expect(shouldStartWebSession(false, true)).toBe(false)
  })
})
