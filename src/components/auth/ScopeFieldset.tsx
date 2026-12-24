import type { Dictionary } from '@/i18n/dictionary'
import { SCOPE_HINTS, type Scope } from '@/server/oauth/scopes'

/** Every scope the agent asked for, each one the User can untick (design §8.4, §18.7.4; spec §10.8). */
export function ScopeFieldset({ dict, scopes, previouslyGranted = [] }: { dict: Dictionary; scopes: readonly Scope[]; previouslyGranted?: readonly Scope[] }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-semibold">{dict.consent.scopesTitle}</legend>
      <p className="text-sm text-zinc-500">{dict.consent.scopesHelp}</p>
      {scopes.map((scope) => (
        <label key={scope} className="flex items-start gap-2" data-scope={scope}>
          <input type="checkbox" name="scope" value={scope} defaultChecked className="mt-1" />
          <span>
            <span className="block">{dict.scopes[scope]}</span>
            <span className="flex flex-wrap gap-2 text-xs">
              <code>{scope}</code>
              {SCOPE_HINTS[scope].changes === 'irreversible' && (
                <span data-hint="irreversible" className="text-red-700">
                  {dict.consent.irreversible}
                </span>
              )}
              {SCOPE_HINTS[scope].personal_data && (
                <span data-hint="personal-data" className="text-amber-800">
                  {dict.consent.personalData}
                </span>
              )}
              {previouslyGranted.includes(scope) && (
                <span data-hint="previously-granted" className="text-zinc-500">
                  {dict.consent.previouslyGranted}
                </span>
              )}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}
