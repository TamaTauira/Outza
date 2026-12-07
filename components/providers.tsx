'use client'

import { useEffect, useRef } from 'react'
import { SessionProvider, useSession } from 'next-auth/react'
import { syncSavedWithAccount, setSavedAccountLinked } from '@/lib/saved'
import { bindItineraryUser } from '@/lib/itinerary'
import {
  ensurePwaPartition,
  partitionForUserId,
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
      // Gate the first sync on the partition post (red review, PR 663):
      // this component mounts before PwaSync, so without the gate the
      // first GET /api/me/saved could run before the new account's
      // partition post is even dispatched. The gate only orders that
      // dispatch before the sync; it does not guarantee the worker has
      // applied the new partition yet. ensurePwaPartition resolves even
      // when no worker exists, so this never blocks the sync where there
      // is no cache to race with. The load-bearing protection is the
      // `?owner=` read discriminator in lib/saved.ts, which makes a
      // cross-account cached read impossible regardless of partition
      // timing.
      void (async () => {
        await ensurePwaPartition(id)
        syncSavedWithAccount(id)
      })()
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
 * The actual register + post lives in ensurePwaPartition (lib/pwa.ts),
 * the same single code path SavedSync gates its first sync on.
 */
function PwaSync() {
  const { data, status } = useSession()
  const posted = useRef<string | null>(null)
  const currentId = useRef<string | null>(null)
  useEffect(() => {
    if (status === 'loading') return
    const id = status === 'authenticated' ? data?.user?.id ?? null : null
    currentId.current = id
    let cancelled = false
    void (async () => {
      const partition = await partitionForUserId(id)
      if (cancelled || posted.current === partition) return
      posted.current = partition
      await ensurePwaPartition(id)
    })()
    return () => { cancelled = true }
  }, [data, status])
  // A mid-session worker update can delete the meta cache that records
  // the partition; the posted marker above would then stop us re-posting
  // until reload and offline caching would silently pause (fail-closed,
  // but dead). On controllerchange, reset the marker and re-post the
  // current account's partition through the same code path.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    const onControllerChange = () => {
      posted.current = null
      const id = currentId.current
      void (async () => {
        await ensurePwaPartition(id, { force: true })
        posted.current = await partitionForUserId(id)
      })()
    }
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)
    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
    }
  }, [])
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
