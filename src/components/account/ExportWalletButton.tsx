'use client'

import { useAuth } from '@/components/auth/AuthProvider'

/** Opens the wallet provider's export dialog; our server never sees the key (FR-WAL-05, design §5.6). */
export function ExportWalletButton({ label, unavailable }: { label: string; unavailable: string }) {
  const auth = useAuth()
  if (!auth.canExport) {
    return (
      <p className="text-sm text-zinc-500" data-status="export-unavailable">
        {unavailable}
      </p>
    )
  }
  return (
    <button type="button" onClick={() => void auth.exportWallet()} className="self-start rounded border border-zinc-400 px-3 py-1 text-sm">
      {label}
    </button>
  )
}
