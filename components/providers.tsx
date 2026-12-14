'use client'

import { useEffect, useRef } from 'react'
import { SessionProvider, useSession } from 'next-auth/react'
import { syncSavedWithAccount, setSavedAccountLinked } from '@/lib/saved'
import { bindItineraryUser } from '@/lib/itinerary'
import {
  ensurePwaPartition,
  partitionForUserId,
} from '@/lib/pwa'
import { AgeGateGuard } from '@/components/age-gate'
import { JoinPrompt } from '@/components/join-prompt'
import { VerifyEmailBanner } from '@/components/verify-email-banner'
import { LegalAcceptPrompt } from '@/components/legal-accept-prompt'
import { IosInstallPrompt } from '@/components/ios-install-prompt'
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
 *
 * Signed-out is handled inside ensurePwaPartition, not here: a session
 * that merely RESOLVES as signed-out is not proof of sign-out (on a
 * cold offline load the session fetch fails and the app resolves as
 * signed-out — pre-live audit, PR 663, probe 3), so `anon` is posted
 * only when the session endpoint itself definitively answers empty.
 * That is why the posted marker below is only advanced for a real
 * account id: for a signed-out resolution there is no partition this
 * component can honestly mark as posted — the probe may have posted
 * `anon`, another account's partition, or nothing at all — so the
 * marker is cleared and the next session resolution probes again.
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
      if (id === null) {
        await ensurePwaPartition(null)
        if (!cancelled) posted.current = null
        return
      }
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
        // Route through the same guarded code path as every other
        // posting (red re-review, PR 663, C3): ensurePwaPartition's
        // null path probes under the generation guard, so a probe
        // started from this stale capture can never land after a
        // newer sign-in and overwrite its partition.
        await ensurePwaPartition(id, { force: true })
        // The session may have changed while the (possibly probing)
        // call was in flight: only record the marker if the account
        // captured at the event is still the current one — otherwise
        // the newer resolution's own effect owns the marker now.
        if (currentId.current !== id) return
        // Only a real account's partition can be marked as posted: for
        // a signed-out resolution the probe inside ensurePwaPartition
        // decides what (if anything) was posted — see PwaSync above.
        posted.current = id === null ? null : await partitionForUserId(id)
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
      <AgeGateGuard />
      <VerifyEmailBanner />
      <LegalAcceptPrompt />
      <IosInstallPrompt />
      {children}
      <JoinPrompt />
    </SessionProvider>
  )
}
