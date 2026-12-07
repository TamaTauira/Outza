'use client'

import { useEffect, useRef } from 'react'
import { SessionProvider, useSession } from 'next-auth/react'
import { syncSavedWithAccount, setSavedAccountLinked } from '@/lib/saved'
import { bindItineraryUser } from '@/lib/itinerary'
import {
  partitionForUserId,
  postActivePartition,
  registerPwaServiceWorker,
} from '@/lib/pwa'
import { JoinPrompt } from '@/components/join-prompt'
import { VerifyEmailBanner } from '@/components/verify-email-banner'
import { LegalAcceptPrompt } from '@/components/legal-accept-prompt'
import { installScrollMemory } from '@/lib/scroll-memory'

function SavedSync() {
  const { data, status } = useSession()
  const synced = useRef<string | null>(null)
  useEffect(() => {
    if (status === 'loading') return
    const id = status === 'authenticated' ? data?.user?.id ?? null : null
    setSavedAccountLinked(!!id, id)
    bindItineraryUser(id)
    if (id && synced.current !== id) {
      synced.current = id
      syncSavedWithAccount(id)
    }
    if (!id) synced.current = null
  }, [data, status])
  return null
}

/**
 * Registers the service worker and keeps its per-account cache partition in
 * step with the session, beside SavedSync and on the same pattern: the
 * account id becomes its SHA-256 partition, signed-out becomes `anon`, and
 * the worker deletes every other partition's caches when it changes — so a
 * shared browser never serves one account's offline pages to the next.
 */
function PwaSync() {
  const { data, status } = useSession()
  const posted = useRef<string | null>(null)
  useEffect(() => {
    if (status === 'loading') return
    let cancelled = false
    void (async () => {
      await registerPwaServiceWorker()
      const id = status === 'authenticated' ? data?.user?.id ?? null : null
      const partition = await partitionForUserId(id)
      if (cancelled || posted.current === partition) return
      posted.current = partition
      await postActivePartition(partition)
    })()
    return () => { cancelled = true }
  }, [data, status])
  return null
}

export function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => { installScrollMemory() }, [])
  return (
    <SessionProvider>
      <SavedSync />
      <PwaSync />
      <VerifyEmailBanner />
      <LegalAcceptPrompt />
      {children}
      <JoinPrompt />
    </SessionProvider>
  )
}
