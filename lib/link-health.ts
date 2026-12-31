/**
 * Outbound link health: the "Get tickets" / "More info" link an event page
 * sends a visitor to must still be there.
 *
 * Ticket and listing pages rot independently of the feeds that list the
 * event: a source keeps re-listing an event whose Humanitix page has been
 * taken down, and nothing noticed (E2E-48 — a live census on 2026-11-30
 * found 22 confirmed-dead links across 25 upcoming events, ~1.1% of unique
 * live ticket links). The retirement pass cannot see this: it judges the
 * source listing, never the outbound URL itself.
 *
 * This pass checks the exact stored URL `eventOutbound()` would send a
 * visitor to (lib/listing-link.ts; generated search fallbacks are not
 * checked — they are not the event's own page), on the same discipline as
 * lib/retirement.ts:
 * - Only a definitive 404 or 410 counts as dead. A 403, 429, 5xx, timeout
 *   or network error proves nothing — Ticketmaster bot-blocks server-side
 *   fetches outright — so it never counts toward a hide. An unknown result
 *   neither counts nor breaks a chain: the rule is two consecutive DEAD
 *   CHECKS of the event's current URL (a URL change restarts the count,
 *   because the old page's death says nothing about the new one).
 * - A hide is one transaction: deletedAt, the LINK_RETIRED audit and the
 *   ledger row that records ownership land together or not at all, so a
 *   pass killed mid-flight can never leave a hide the next pass cannot
 *   see and restore. Restores are symmetric, and a restore only lifts the
 *   delete whose timestamp is the hide this pass recorded (within a few
 *   seconds) — a delete set by anyone else, at any other time, is never
 *   lifted.
 * - A host whose UNVERIFIED links suddenly read dead at an implausible
 *   rate is treated as a broken checker target, not a vanishing
 *   catalogue: judged per unique URL (one shared page is one observation,
 *   however many events point at it), its unverified dead results that
 *   pass do not count, hides they would have caused are held, an OPEN
 *   audit is left for admins, and the accumulated miss counts of its
 *   events judged in the pass are unwound to zero — a miss earned while
 *   the host may have been walled is not evidence, and left in place it
 *   would let one later dead read complete a hide the wall half-built.
 *   This mirrors retirement's guard, including its accepted trade-off: a
 *   host that reads broken on every pass can never mass-hide on
 *   unverified evidence, and the OPEN audit is the escalation path.
 *   Body-verified verdicts stand outside this guard (next bullet): they
 *   count on any host, bounded instead by a per-host hide cap
 *   (LINK_MAX_HIDES_PER_HOST_PER_PASS) so no single pass can hide more
 *   than a handful of one host's events whatever the evidence class.
 * - A 404 is only trusted when it is the host's own not-found page.
 *   Humanitix and Eventbrite sit behind bot protection that answers
 *   suspected bots with a 404, and the production checker reads ~85 dead
 *   per pass (~29% of judged) while the same URLs fetched elsewhere with
 *   the identical request read ~2-3% dead (2026-12-03). So for those
 *   hosts a 404 counts as dead only when the first bytes of the body
 *   carry the host's genuine not-found wording; any other 404 body is
 *   'unknown'. Body verification changes what counts as dead. It did
 *   not, at first, exempt a verdict from the suspicion guard: the
 *   markers are the hosts' generic 404/error templates, so a bot-block
 *   serving the host's own 404 page would verify, and only the guard's
 *   rate test could catch that — a verified dead rate above the guard's
 *   thresholds held hides, exactly as an unverified one did.
 *   The first body-verified pass deepened the worry (2026-12-02
 *   22:23Z): Humanitix read 70 dead of 159 judged and ALL 70 verified —
 *   the responses served to this egress carry the genuine wording, so
 *   the marker test alone could not discriminate there. Every
 *   marker-host 404/410 therefore also logs a response fingerprint
 *   (marker variant and byte offset, body length, body/prefix hashes,
 *   app-served header) so the block response can be told apart from a
 *   genuine per-event not-found page from the logs alone: genuine pages
 *   vary per event (four confirmed-dead Humanitix pages measured from a
 *   clean egress: 98.5–106.3KB, four distinct hashes, the removed-event
 *   marker at byte 1636; the generic unknown-slug page is a fixed
 *   48,410-byte body with its marker at 1635).
 *   The fingerprints then REFUTED the wall hypothesis for that pass
 *   (2026-12-02 23:23Z): every one of the 85 fingerprinted responses was
 *   re-fetched within the hour from an independent egress and all 85
 *   agreed with production — same variant, same status, byte-identical
 *   body lengths on Eventbrite. The dead verdicts were genuine; what had
 *   actually failed was the guard's premise. The catalogue's Humanitix
 *   link population really is mostly dead (the feed keeps listing events
 *   whose pages were taken down — the E2E-48 failure mode this pass
 *   exists for), so a share-based hold tripped every pass and suppressed
 *   genuine hides indefinitely. Resolution: a body-verified verdict is
 *   now trusted on any host — the two-miss rule and the per-host hide
 *   cap bound it — and the suspicion guard judges only unverified
 *   verdicts, where a bare status code is all the evidence there is.
 *   The fingerprints stay as the standing tripwire: if a future pass's
 *   fingerprints stop agreeing with spot re-fetches, or collapse onto
 *   one template across many URLs, the wall is real after all and the
 *   verified exemption must be revisited. And a host whose hides hit
 *   the cap raises an OPEN audit (LINK_HEALTH_CAPPED), so an
 *   implausible verified-dead rate pages a human instead of only
 *   logging; that pass's fingerprint lines are the evidence the audit
 *   is judged against.
 * - Unknown verdicts still stamp the ledger's checkedAt. Without that, a
 *   permanently bot-blocked host's events would sit at the front of the
 *   rotation forever and starve every other host's checks.
 *
 * State lives in the EventLinkHealth table (one row per checked event).
 * The pass no-ops until that table exists — see
 * prisma/sql/20261130_event_link_health.sql — so the code is safe to
 * deploy before the DDL is applied. Runs inside the finalize cycle, after
 * the retirement pass; no new cron. Every phase is deadline-checked
 * against the pass budget, and the state guards above keep two
 * overlapping passes (an overrun orphan and the next cycle) convergent
 * rather than conflicting.
 */
import { createHash } from 'node:crypto'
import { NOT_CANCELLED_STATUS_WHERE, escapeLikePattern } from '@/lib/community-shared'
import { prisma } from '@/lib/prisma'
import { eventOutbound } from '@/lib/listing-link'
import { toSydneyParts } from '@/lib/event-store-parts'

export const LINK_HEALTH_BUDGET_MS = 60_000
/** Consecutive confirmed-dead checks of the current URL before a link can hide its event. */
export const LINK_MISSES_BEFORE_HIDE = 2
/**
 * Unverified-dead share of a host's judged URLs beyond both bounds looks
 * like a broken target, not rot. Calibrated against measured genuine rot:
 * a 2026-11-30 census found ~1.1% of unique live ticket links dead, and
 * same-request fetches from a clean egress read 1.6–3.4% dead — so a host
 * whose UNVERIFIED results read above 10% dead is 3–10× the genuine rate
 * and is treated as unverifiable for the pass. (Body-verified verdicts are
 * not the guard's business any more — see the header: verification was
 * validated against an independent egress, so the guard judges only the
 * verdicts that carry no body evidence.)
 */
export const LINK_SUSPICIOUS_SHARE = 0.1
export const LINK_SUSPICIOUS_MIN = 5
/**
 * Most events one pass may hide on a single host. Verified hides are
 * trusted, but trust is not a blank cheque: if a host's responses ever
 * did turn hostile, one pass can still only take this many of its events,
 * the excess stays listed with its miss count intact, and the cap line in
 * the pass log makes the drain rate auditable. For the genuine backlog
 * (a catalogue whose dead links were held for weeks) the cap is a
 * throttle, not a wall: the backlog drains over successive passes.
 */
export const LINK_MAX_HIDES_PER_HOST_PER_PASS = 10
/** Diagnostic body-read cap for marker-host 404/410 fingerprints (see fingerprintBody). */
const DIAG_BODY_CAP_BYTES = 512 * 1024
/**
 * How close a delete's timestamp must be to the hide this pass recorded
 * for a restore to call it ours (mirrors retirement's authorship test,
 * tighter because the value round-trips from our own ledger write).
 */
export const LINK_DELETE_AUTHORSHIP_TOLERANCE_MS = 5_000
const CHECK_TIMEOUT_MS = 5_000
const CHECK_CONCURRENCY = 10
const PASS_CANDIDATE_CAP = 350
const FETCH_BUDGET_MS = 40_000
const CHECK_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export type LinkVerdict = 'alive' | 'dead' | 'unknown'

/** One checked URL's verdict, plus whether a dead verdict was body-verified (below). */
export type LinkCheckResult = {
  verdict: LinkVerdict
  verified: boolean
}

/** Only a definitive "this page is gone" counts. Everything else is no judgement. */
export function classifyLinkStatus(status: number): LinkVerdict {
  if (status === 404 || status === 410) return 'dead'
  if (status >= 200 && status < 400) return 'alive'
  return 'unknown'
}

/**
 * Genuine not-found pages, observed 2026-12-03 from live fetches. The
 * wording sits in the first 2KB of each host's 404 body, and none of it
 * appears on the same host's live pages — except Eventbrite's marker,
 * which also occurs inside a live page's script bundle at ~183KB, so the
 * match is prefix-bounded (DEAD_BODY_PREFIX_BYTES) and that bound is
 * what discriminates.
 *
 * - Humanitix serves two 404 variants: a removed/unpublished event reads
 *   "This event is currently not available", an unknown slug reads "The
 *   page you were looking for". ("This event is yet to launch" appears on
 *   the same removed-event page but describes an event that exists and has
 *   not launched yet, so it is deliberately NOT a marker — a pending event
 *   must never verify as dead.)
 * - Eventbrite's unknown-event page opens with "Something went wrong".
 *   The TLD list is production-derived (the Eventbrite hosts in live data
 *   are .com, .com.au and .sg, plus .co.uk/.ca/.co.nz for neighbours);
 *   an unlisted TLD falls back to pre-fix status-only dead, guard included.
 */
export const DEAD_BODY_PREFIX_BYTES = 16_384
const DEAD_BODY_MARKERS: { host: RegExp; markers: string[] }[] = [
  {
    host: /(^|\.)humanitix\.com$/i,
    markers: ['This event is currently not available', 'The page you were looking for'],
  },
  { host: /(^|\.)eventbrite\.(com|com\.au|sg|co\.uk|ca|co\.nz)$/i, markers: ['Something went wrong'] },
]

export function hostHasDeadMarkers(host: string): boolean {
  return DEAD_BODY_MARKERS.some((entry) => entry.host.test(host))
}

/** True when the body's opening bytes carry the host's own not-found wording. The bound holds here, not only at the call site. */
export function deadBodyVerified(host: string, bodyPrefix: string): boolean {
  const entry = DEAD_BODY_MARKERS.find((candidate) => candidate.host.test(host))
  if (!entry) return false
  const bytes = new TextEncoder().encode(bodyPrefix).subarray(0, DEAD_BODY_PREFIX_BYTES)
  const haystack = new TextDecoder().decode(bytes).toLowerCase()
  return entry.markers.some((marker) => haystack.includes(marker.toLowerCase()))
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * What production actually received for a marker-host 404/410, logged once
 * per URL per pass. Genuine not-found pages are per-event documents (they
 * embed the event's id and its host's branding, so length and hashes vary
 * from URL to URL); a block response served by bot protection is the same
 * template whatever URL was asked for. The fingerprint is the evidence
 * that tells those apart from the pass logs alone. It never feeds a
 * verdict — it is diagnostics only.
 */
export type LinkFingerprint = {
  url: string
  host: string
  status: number
  /** Bytes of body actually read (capped at DIAG_BODY_CAP_BYTES). */
  bodyBytes: number
  bodyTruncated: boolean
  /** sha256 of the first DEAD_BODY_PREFIX_BYTES of the body. */
  prefixHash: string
  /** sha256 of everything read. */
  bodyHash: string
  /** The host marker found first in the body, if any. */
  marker: string | null
  /** Byte offset of that marker, -1 when none matched. */
  markerOffset: number
  /**
   * Whether that marker sits inside the verdict prefix. A marker found
   * only past it (e.g. inside a script bundle) did NOT verify this
   * response, whatever the marker fields above say.
   */
  markerInPrefix: boolean
  server: string | null
  /** The response came from the host's own app (Humanitix serves x-sveltekit-page), not an edge template. */
  appServed: boolean
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  if (needle.length === 0 || needle.length > haystack.length) return -1
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

/** Pure fingerprint of a marker-host response body: which marker, where, and the two hashes. Exported for tests. */
export function fingerprintBody(
  host: string,
  body: Uint8Array,
): { marker: string | null; markerOffset: number; markerInPrefix: boolean; prefixHash: string; bodyHash: string } {
  const entry = DEAD_BODY_MARKERS.find((candidate) => candidate.host.test(host))
  let marker: string | null = null
  let markerOffset = -1
  if (entry) {
    const encoder = new TextEncoder()
    for (const candidate of entry.markers) {
      const offset = indexOfBytes(body, encoder.encode(candidate))
      if (offset >= 0 && (markerOffset < 0 || offset < markerOffset)) {
        marker = candidate
        markerOffset = offset
      }
    }
  }
  return {
    marker,
    markerOffset,
    markerInPrefix: markerOffset >= 0 && markerOffset < DEAD_BODY_PREFIX_BYTES,
    prefixHash: createHash('sha256').update(body.subarray(0, DEAD_BODY_PREFIX_BYTES)).digest('hex'),
    bodyHash: createHash('sha256').update(body).digest('hex'),
  }
}

export type LinkCheckInput = {
  eventId: string
  url: string
  /** The URL the ledger last checked for this event; a change restarts the miss count. */
  lastUrl: string | null
  /** The event's current soft-delete, if any. */
  deletedAt: Date | null
  /** Ledger state before this pass: consecutive dead count and whether this pass owns a hide. */
  misses: number
  retiredAt: Date | null
}

export type LinkHealthPlan = {
  /** Final ledger state per checked event (the runner stamps checkedAt itself). */
  upserts: { eventId: string; url: string; misses: number; retiredAt: Date | null }[]
  hideEventIds: string[]
  restoreEventIds: string[]
  /** Events that met the hide rule but were held because their host read suspicious. */
  heldEventIds: string[]
  /** Held hides per host, for the admin audits. */
  heldByHost: Record<string, number>
  /** Events that met the hide rule but were deferred by the per-host hide cap; their misses stand. */
  cappedEventIds: string[]
  /** Capped hides per host, for the pass log. */
  cappedByHost: Record<string, number>
  /** Hosts whose dead rate this pass was implausible. */
  suspiciousHosts: string[]
  judged: number
  dead: number
  /** Body-verified dead verdicts (genuine not-found pages — trusted on any host; the suspicion guard judges unverified dead only). */
  verifiedDead: number
  /** Judged/dead per host, for the pass log — the guard's verdicts are only as good as this breakdown. */
  byHost: Record<string, { judged: number; dead: number; verifiedDead: number; capped: number }>
}

/**
 * Pure plan for one pass. `verdicts` carries one result per checked URL;
 * events whose URL has no verdict were not reached this pass and are left
 * completely untouched (no stamp, no miss change). Suspicion is judged per
 * unique URL: a page shared by fifty events is one observation. Suspicion
 * is computed over UNVERIFIED dead verdicts only: a body-verified verdict
 * was validated against an independent egress (see the header), so it
 * counts on any host, subject only to the per-host hide cap; an unverified
 * dead rate above the thresholds holds that host's unverified hides, and
 * the accumulated misses of its events judged in the pass are unwound to
 * zero (see the branches below).
 */
export function planLinkHealth(input: {
  checks: LinkCheckInput[]
  verdicts: Map<string, LinkCheckResult>
  now: Date
}): LinkHealthPlan {
  const judgedByHost = new Map<string, number>()
  const deadByHost = new Map<string, number>()
  const verifiedDeadByHost = new Map<string, number>()
  const unverifiedDeadByHost = new Map<string, number>()
  const unknownHosts = new Set<string>()
  let judged = 0
  let dead = 0
  let verifiedDead = 0
  for (const [url, result] of input.verdicts) {
    if (result.verdict === 'unknown') {
      unknownHosts.add(hostOf(url))
      continue
    }
    const host = hostOf(url)
    judged++
    judgedByHost.set(host, (judgedByHost.get(host) ?? 0) + 1)
    if (result.verdict === 'dead') {
      dead++
      deadByHost.set(host, (deadByHost.get(host) ?? 0) + 1)
      if (result.verified) {
        verifiedDead++
        verifiedDeadByHost.set(host, (verifiedDeadByHost.get(host) ?? 0) + 1)
      } else {
        unverifiedDeadByHost.set(host, (unverifiedDeadByHost.get(host) ?? 0) + 1)
      }
    }
  }
  // Suspicion is computed over UNVERIFIED dead verdicts only. A verified
  // verdict carries the host's own not-found page as evidence and was
  // validated against an independent egress (see the header), so it is
  // not the guard's to second-guess; the guard exists for verdicts that
  // rest on a bare status code.
  const suspiciousHosts: string[] = []
  for (const [host, hostUnverifiedDead] of unverifiedDeadByHost) {
    const hostJudged = judgedByHost.get(host) ?? 0
    if (hostUnverifiedDead >= LINK_SUSPICIOUS_MIN && hostJudged > 0 && hostUnverifiedDead > hostJudged * LINK_SUSPICIOUS_SHARE) {
      suspiciousHosts.push(host)
    }
  }
  const suspicious = new Set(suspiciousHosts)

  const upserts: LinkHealthPlan['upserts'] = []
  const hideEventIds: string[] = []
  const restoreEventIds: string[] = []
  const heldEventIds: string[] = []
  const heldByHost: Record<string, number> = {}
  for (const check of input.checks) {
    const result = input.verdicts.get(check.url)
    if (!result) continue
    const verdict = result.verdict
    // A changed URL restarts the count: the old page's death is not
    // evidence about the new one. Ownership of an existing hide is NOT
    // released by a URL change — the event is still hidden because of us,
    // and a live verdict on its current URL restores it below.
    const baseMisses = check.lastUrl && check.lastUrl !== check.url ? 0 : check.misses
    let misses = baseMisses
    // Ownership of a hide only counts while the delete it set is still in
    // place. If someone lifted the delete out-of-band, the stale retiredAt
    // must not block a future hide, so it is released here.
    let retiredAt = check.retiredAt && check.deletedAt ? check.retiredAt : null
    if (verdict === 'alive') {
      misses = 0
      if (retiredAt) {
        restoreEventIds.push(check.eventId)
        retiredAt = null
      }
    } else if (verdict === 'unknown' && suspicious.has(hostOf(check.url)) && !retiredAt) {
      // No judgement on this link — but the host's other results this pass
      // say its reads cannot be trusted, so a miss banked earlier does not
      // survive either. (Retired events are exempt: their count is moot
      // and their ownership record must not be disturbed.)
      misses = 0
    } else if (verdict === 'dead') {
      if (!result.verified && suspicious.has(hostOf(check.url))) {
        // A distrusted pass for UNVERIFIED verdicts: the dead result does
        // not count, and a hide it would have completed is held rather
        // than actioned. The accumulated count is unwound too: misses
        // banked while the host may have been walled are not evidence,
        // and left in place a single later dead read would complete a
        // hide the wall half-built. Verified verdicts skip this branch
        // entirely — they count on any host (see the header).
        if (!retiredAt) misses = 0
        if (!retiredAt && !check.deletedAt && baseMisses + 1 >= LINK_MISSES_BEFORE_HIDE) {
          heldEventIds.push(check.eventId)
          const host = hostOf(check.url)
          heldByHost[host] = (heldByHost[host] ?? 0) + 1
        }
      } else {
        misses = baseMisses + 1
        if (!retiredAt && !check.deletedAt && misses >= LINK_MISSES_BEFORE_HIDE) {
          hideEventIds.push(check.eventId)
          retiredAt = input.now
        }
      }
    }
    upserts.push({ eventId: check.eventId, url: check.url, misses, retiredAt })
  }
  // The per-host hide cap: the first LINK_MAX_HIDES_PER_HOST_PER_PASS
  // hide candidates on each host (in candidate order — the runner puts
  // previously-hidden and miss-carrying events first) hide this pass; the
  // rest are deferred with their miss count intact and no ownership
  // stamped, so a later pass can complete them.
  const cappedEventIds: string[] = []
  const cappedByHost: Record<string, number> = {}
  const cappedSet = new Set<string>()
  {
    const hidesPerHost = new Map<string, number>()
    const checkById = new Map(input.checks.map((c) => [c.eventId, c]))
    for (const eventId of hideEventIds) {
      const host = hostOf(checkById.get(eventId)?.url ?? '')
      const count = hidesPerHost.get(host) ?? 0
      if (count >= LINK_MAX_HIDES_PER_HOST_PER_PASS) {
        cappedSet.add(eventId)
        cappedEventIds.push(eventId)
        cappedByHost[host] = (cappedByHost[host] ?? 0) + 1
      } else {
        hidesPerHost.set(host, count + 1)
      }
    }
    if (cappedSet.size) {
      for (const upsert of upserts) {
        if (cappedSet.has(upsert.eventId)) upsert.retiredAt = null
      }
    }
  }
  const finalHideEventIds = cappedSet.size ? hideEventIds.filter((id) => !cappedSet.has(id)) : hideEventIds
  const byHost: LinkHealthPlan['byHost'] = {}
  for (const [host, hostJudged] of judgedByHost) {
    byHost[host] = {
      judged: hostJudged,
      dead: deadByHost.get(host) ?? 0,
      verifiedDead: verifiedDeadByHost.get(host) ?? 0,
      capped: cappedByHost[host] ?? 0,
    }
  }
  for (const host of unknownHosts) {
    if (!byHost[host]) byHost[host] = { judged: 0, dead: 0, verifiedDead: 0, capped: 0 }
  }
  return {
    upserts,
    hideEventIds: finalHideEventIds,
    restoreEventIds,
    heldEventIds,
    heldByHost,
    cappedEventIds,
    cappedByHost,
    suspiciousHosts,
    judged,
    dead,
    verifiedDead,
    byHost,
  }
}

/**
 * Read the opening BYTES of a response body, then stop: the markers live
 * in the first 2KB. Bytes, not characters — the bound is a byte bound, so
 * chunks are accumulated as bytes and decoded once. Exported for tests.
 */
export async function readBodyPrefix(res: Response, limit: number): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      bytes += value.byteLength
      if (bytes >= limit) break
    }
  } catch {
    // A body that stops mid-read still yields the bytes already read;
    // a marker in those bytes is within the bound, so it still counts.
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* the fetch is done with this body either way */
    }
  }
  const all = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    all.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(all.subarray(0, limit))
}

/**
 * Read up to `cap` bytes of a response body, then stop. Same discipline as
 * readBodyPrefix (bytes, not characters; a body that stops mid-read still
 * yields what arrived), generalised so the diagnostic read and the verdict
 * read are one and the same bytes — the fingerprint describes exactly the
 * response the verdict was derived from.
 */
export async function readBodyBytes(
  res: Response,
  cap: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = res.body?.getReader()
  if (!reader) return { bytes: new Uint8Array(0), truncated: false }
  const chunks: Uint8Array[] = []
  let bytes = 0
  let truncated = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      bytes += value.byteLength
      if (bytes >= cap) {
        truncated = true
        break
      }
    }
  } catch {
    // A body that stops mid-read still yields the bytes already read.
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* the fetch is done with this body either way */
    }
  }
  const all = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    all.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes: all.subarray(0, cap), truncated }
}

export async function fetchVerdict(
  url: string,
  onFingerprint?: (fingerprint: LinkFingerprint) => void,
): Promise<LinkCheckResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': CHECK_UA, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    })
    const verdict = classifyLinkStatus(res.status)
    // The marker check follows the redirect: the body read is the
    // post-redirect page, so its host — not the original URL's — decides
    // which markers apply. A marker-host URL redirected to a third-party
    // error page verifies nothing.
    const finalHost = hostOf(res.url || url)
    if ((res.status === 404 || res.status === 410) && hostHasDeadMarkers(finalHost)) {
      // For a marker host a bare 404 proves nothing — its bot protection
      // answers suspected bots with a 404. Only the host's own not-found
      // page counts as dead; anything else is no judgement. The read is
      // wider than the verdict needs (up to the diagnostic cap) so the
      // logged fingerprint covers the whole response; the verdict itself
      // still derives from exactly the first DEAD_BODY_PREFIX_BYTES.
      const { bytes, truncated } = await readBodyBytes(res, DIAG_BODY_CAP_BYTES)
      const prefix = new TextDecoder().decode(bytes.subarray(0, DEAD_BODY_PREFIX_BYTES))
      const verified = deadBodyVerified(finalHost, prefix)
      const result: LinkCheckResult = { verdict: verified ? 'dead' : 'unknown', verified }
      if (onFingerprint) {
        // Diagnostics are fully isolated: the verdict is already derived,
        // and a fingerprinting failure is swallowed — it can lose a log
        // line, never change the verdict it describes.
        try {
          onFingerprint({
            url,
            host: finalHost,
            status: res.status,
            bodyBytes: bytes.byteLength,
            bodyTruncated: truncated,
            ...fingerprintBody(finalHost, bytes),
            server: res.headers.get('server'),
            appServed: res.headers.get('x-sveltekit-page') != null,
          })
        } catch {
          /* a lost fingerprint line is a logging gap, never a verdict */
        }
      }
      return result
    }
    try {
      await res.body?.cancel()
    } catch { /* the status was all we needed */ }
    return { verdict, verified: false }
  } catch {
    return { verdict: 'unknown', verified: false }
  } finally {
    clearTimeout(timer)
  }
}

/** Fetch each unique URL once, bounded by concurrency and a start deadline. */
async function fetchAllVerdicts(
  urls: string[],
  deadlineMs: number,
): Promise<{ verdicts: Map<string, LinkCheckResult>; fingerprints: LinkFingerprint[] }> {
  const verdicts = new Map<string, LinkCheckResult>()
  const fingerprints: LinkFingerprint[] = []
  let next = 0
  const worker = async () => {
    while (next < urls.length) {
      if (Date.now() > deadlineMs) return
      const url = urls[next++]
      verdicts.set(url, await fetchVerdict(url, (fp) => fingerprints.push(fp)))
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, urls.length) }, worker))
  return { verdicts, fingerprints }
}

/**
 * The hide, whole: the delete, its audit and the ledger row that records
 * ownership commit together or not at all — a pass killed anywhere can
 * never leave a hide the ledger does not know about.
 */
async function hideForDeadLink(check: LinkCheckInput, misses: number, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.event.updateMany({
      where: { id: check.eventId, deletedAt: null },
      data: { deletedAt: now },
    })
    if (res.count === 0) return false
    await tx.qualityAudit.create({
      data: {
        eventId: check.eventId,
        action: 'LINK_RETIRED',
        status: null,
        detail: `The page this event's outbound link points to (${check.url}) returned 404/410 on ${LINK_MISSES_BEFORE_HIDE} consecutive link-health checks. Soft-hidden, never deleted; it restores automatically when a check finds the link alive again.`,
      },
    })
    await tx.eventLinkHealth.upsert({
      where: { eventId: check.eventId },
      create: { eventId: check.eventId, url: check.url, checkedAt: now, misses, retiredAt: now },
      update: { url: check.url, checkedAt: now, misses, retiredAt: now },
    })
    return true
  })
}

/**
 * The restore, whole — and it only lifts OUR delete: the update pins
 * deletedAt to the hide timestamp the ledger recorded (within the
 * authorship tolerance), so a delete set by anyone else, or re-set after
 * a manual restore, is never lifted.
 */
async function restoreForLiveLink(check: LinkCheckInput, now: Date): Promise<boolean> {
  const retiredAt = check.retiredAt
  if (!retiredAt) return false
  return prisma.$transaction(async (tx) => {
    const res = await tx.event.updateMany({
      where: {
        id: check.eventId,
        deletedAt: {
          gte: new Date(retiredAt.getTime() - LINK_DELETE_AUTHORSHIP_TOLERANCE_MS),
          lte: new Date(retiredAt.getTime() + LINK_DELETE_AUTHORSHIP_TOLERANCE_MS),
        },
      },
      data: { deletedAt: null },
    })
    if (res.count === 0) return false
    await tx.qualityAudit.create({
      data: {
        eventId: check.eventId,
        action: 'LINK_RESTORED',
        status: null,
        detail: `The outbound link (${check.url}) answers again after this event was hidden for a dead link. Soft-delete lifted.`,
      },
    })
    await tx.eventLinkHealth.upsert({
      where: { eventId: check.eventId },
      create: { eventId: check.eventId, url: check.url, checkedAt: now, misses: 0, retiredAt: null },
      update: { url: check.url, checkedAt: now, misses: 0, retiredAt: null },
    })
    return true
  })
}

/** True when the probe failure means "no table / no generated client yet" rather than a real fault. */
function isNotDeployedError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code
  if (code === 'P2021') return true // the table does not exist in the database
  const message = err instanceof Error ? err.message : String(err)
  return /eventLinkHealth is not a function|Cannot read properties of undefined/i.test(message)
}

const EMPTY = { checked: 0, judged: 0, dead: 0, hidden: 0, restored: 0, held: 0, capped: 0, verifiedDead: 0, byHost: {} as Record<string, { judged: number; dead: number; verifiedDead: number; capped: number }> }

/**
 * One link-health pass. Idempotent in the same way the retirement pass is:
 * hides and restores derive from the ledger, so a repeat pass changes
 * nothing the first one settled. Never throws for a missing table — until
 * the DDL lands there is simply nothing to check with; any other probe
 * failure is a real fault and is reported to the finalize cycle log.
 */
export async function runLinkHealthPass(now = new Date()): Promise<typeof EMPTY> {
  try {
    await prisma.eventLinkHealth.findFirst({ select: { eventId: true } })
  } catch (err) {
    if (!isNotDeployedError(err)) throw err
    console.log(
      '[link-health] EventLinkHealth is unavailable; skipping the pass (apply prisma/sql/20261130_event_link_health.sql to enable it)',
      err instanceof Error ? err.message : err,
    )
    return EMPTY
  }

  const deadline = now.getTime() + LINK_HEALTH_BUDGET_MS - 10_000
  const todayStart = new Date(`${toSydneyParts(now).date}T00:00:00.000Z`)
  const scope = {
    date: { gte: todayStart },
    duplicateOfId: null,
    communityKey: null,
    AND: [NOT_CANCELLED_STATUS_WHERE],
    hidden: false,
    OR: [{ moderationStatus: null }, { moderationStatus: { not: 'hidden' } }],
  }
  const select = {
    id: true,
    title: true,
    source: true,
    ticketUrl: true,
    sourceUrl: true,
    organiserUrl: true,
    deletedAt: true,
    linkHealth: { select: { url: true, misses: true, retiredAt: true, checkedAt: true } },
  } as const

  // Events this pass itself hid come first, however old their last check:
  // a link that comes back should restore its event on the next pass.
  const retiredRows = await prisma.eventLinkHealth.findMany({
    where: { retiredAt: { not: null } },
    orderBy: { checkedAt: 'asc' },
    select: { eventId: true },
    take: PASS_CANDIDATE_CAP,
  })
  const retiredEvents = retiredRows.length
    ? await prisma.event.findMany({ where: { ...scope, id: { in: retiredRows.map((r) => r.eventId) } }, select })
    : []

  const live: typeof retiredEvents = []
  let slots = PASS_CANDIDATE_CAP - retiredEvents.length
  if (slots > 0) {
    // Events carrying a miss come before everyone else: their second check
    // must not be starved by a flood of never-checked events, or the
    // two-check rule silently never completes for them.
    const carrying = await prisma.event.findMany({
      where: { ...scope, deletedAt: null, linkHealth: { is: { misses: { gt: 0 } } } },
      orderBy: { linkHealth: { checkedAt: 'asc' } },
      take: slots,
      select,
    })
    live.push(...carrying)
    slots -= carrying.length
  }
  if (slots > 0) {
    const neverChecked = await prisma.event.findMany({
      where: { ...scope, deletedAt: null, linkHealth: { is: null } },
      orderBy: { date: 'asc' },
      take: slots,
      select,
    })
    live.push(...neverChecked)
    slots -= neverChecked.length
  }
  if (slots > 0) {
    const stalest = await prisma.event.findMany({
      where: { ...scope, deletedAt: null, linkHealth: { isNot: null } },
      orderBy: { linkHealth: { checkedAt: 'asc' } },
      take: slots,
      select,
    })
    live.push(...stalest)
  }

  const checks: LinkCheckInput[] = []
  const seen = new Set<string>()
  for (const ev of [...retiredEvents, ...live]) {
    if (seen.has(ev.id)) continue // the candidate tiers can overlap; judge each event once
    seen.add(ev.id)
    if (ev.deletedAt && !ev.linkHealth?.retiredAt) continue // soft-deleted by someone else; never ours to judge
    const outbound = eventOutbound({
      id: ev.id,
      title: ev.title,
      ticketUrl: ev.ticketUrl,
      sourceUrl: ev.sourceUrl,
      organiserUrl: ev.organiserUrl,
      source: ev.source,
    })
    if (!outbound || outbound.kind === 'search') continue
    if (!/^https?:\/\//i.test(outbound.href)) continue
    checks.push({
      eventId: ev.id,
      url: outbound.href,
      lastUrl: ev.linkHealth?.url ?? null,
      deletedAt: ev.deletedAt,
      misses: ev.linkHealth?.misses ?? 0,
      retiredAt: ev.linkHealth?.retiredAt ?? null,
    })
  }
  if (!checks.length) {
    console.log('[link-health]', EMPTY)
    return EMPTY
  }

  const urls = [...new Set(checks.map((c) => c.url))]
  const { verdicts, fingerprints } = await fetchAllVerdicts(urls, now.getTime() + FETCH_BUDGET_MS)
  // One line per marker-host 404/410: what production was actually served,
  // so a block template can be told apart from a genuine not-found page
  // without another deploy. Diagnostics only — no verdict reads these.
  for (const fingerprint of fingerprints) {
    console.log('[link-health] fingerprint', fingerprint)
  }
  const plan = planLinkHealth({ checks, verdicts, now })
  const checkById = new Map(checks.map((c) => [c.eventId, c]))
  const planById = new Map(plan.upserts.map((u) => [u.eventId, u]))

  // Hides and restores write their own ledger rows inside their
  // transactions. The bulk upserts below therefore skip any event whose
  // transaction settled it; for one whose transaction lost a race, the
  // upsert is rewritten to the pre-pass ownership (the check still counts
  // — the link really is dead/alive — but we claim no hide we did not set
  // and release none we still hold).
  const settled = new Set<string>()
  const overrides = new Map<string, { misses: number; retiredAt: Date | null }>()

  let hidden = 0
  for (const eventId of plan.hideEventIds) {
    if (Date.now() > deadline) break
    const check = checkById.get(eventId)
    if (!check) continue
    if (await hideForDeadLink(check, planById.get(eventId)?.misses ?? LINK_MISSES_BEFORE_HIDE, now)) {
      hidden++
      settled.add(eventId)
    } else {
      overrides.set(eventId, { misses: planById.get(eventId)?.misses ?? check.misses, retiredAt: null })
    }
  }
  let restored = 0
  for (const eventId of plan.restoreEventIds) {
    if (Date.now() > deadline) break
    const check = checkById.get(eventId)
    if (!check) continue
    if (await restoreForLiveLink(check, now)) {
      restored++
      settled.add(eventId)
    } else {
      // The delete in place is not the one we recorded, so ownership stays
      // on the ledger (a later manual lift releases it via the planner's
      // normalisation) — but the live verdict honestly resets the count.
      overrides.set(eventId, { misses: 0, retiredAt: check.retiredAt })
    }
  }

  // The bulk loop shares the hide loop's deadline on purpose: if the hides
  // ran out of time, the plan upserts that carry their retiredAt must not
  // be written either (the hide transactions own those rows). Verdicts that
  // go unstamped are simply re-derived next pass.
  const bulk = plan.upserts.filter((u) => !settled.has(u.eventId))
  for (let i = 0; i < bulk.length; i += 100) {
    if (Date.now() > deadline) {
      console.warn('[link-health] budget reached; remaining ledger stamps roll to the next pass', { remaining: bulk.length - i })
      break
    }
    const chunk = bulk.slice(i, i + 100)
    await prisma.$transaction(
      chunk.map((u) => {
        const o = overrides.get(u.eventId)
        const misses = o ? o.misses : u.misses
        const retiredAt = o ? o.retiredAt : u.retiredAt
        return prisma.eventLinkHealth.upsert({
          where: { eventId: u.eventId },
          create: { eventId: u.eventId, url: u.url, checkedAt: now, misses, retiredAt },
          update: { url: u.url, checkedAt: now, misses, retiredAt },
        })
      }),
    )
  }

  if (plan.heldEventIds.length) {
    for (const host of plan.suspiciousHosts) {
      if (Date.now() > deadline) break
      const heldHere = plan.heldByHost[host] ?? 0
      if (!heldHere) continue
      const existing = await prisma.qualityAudit.findFirst({
        where: { action: 'LINK_HEALTH_HELD', status: 'OPEN', detail: { startsWith: escapeLikePattern(`${host} —`) } },
        select: { id: true },
      })
      if (!existing) {
        await prisma.qualityAudit.create({
          data: {
            eventId: null,
            action: 'LINK_HEALTH_HELD',
            status: 'OPEN',
            detail: `${host} — an implausible share of its judged links read dead in one link-health pass, so its dead results did not count and ${heldHere} hide(s) on this host were held. A host answering 404 at that rate is treated as a broken target, not a vanishing catalogue; the holds lift when its results look ordinary again.`,
          },
        })
      }
    }
    console.warn('[link-health] suspicious host held hides', { hosts: plan.suspiciousHosts, held: plan.heldEventIds.length })
  }

  if (plan.cappedEventIds.length) {
    console.warn('[link-health] per-host hide cap applied', { hosts: plan.cappedByHost, capped: plan.cappedEventIds.length })
    // A capped host is hiding at the maximum rate the cap allows. During
    // a genuine backlog drain that is expected — but it is also exactly
    // what a returning bot wall would look like, so it raises the same
    // OPEN-audit escalation as a held host rather than only logging. The
    // audit dedupes per host while OPEN; an admin closing it re-arms it.
    for (const host of Object.keys(plan.cappedByHost)) {
      if (Date.now() > deadline) break
      const cappedHere = plan.cappedByHost[host] ?? 0
      if (!cappedHere) continue
      const existing = await prisma.qualityAudit.findFirst({
        where: { action: 'LINK_HEALTH_CAPPED', status: 'OPEN', detail: { startsWith: escapeLikePattern(`${host} —`) } },
        select: { id: true },
      })
      if (!existing) {
        await prisma.qualityAudit.create({
          data: {
            eventId: null,
            action: 'LINK_HEALTH_CAPPED',
            status: 'OPEN',
            detail: `${host} — verified-dead hides reached the per-host cap (${LINK_MAX_HIDES_PER_HOST_PER_PASS} in one pass) and ${cappedHere} more were deferred. Either a genuine dead-link backlog is draining, or this host has started answering not-found pages at an implausible rate; the pass's fingerprint lines are the evidence to judge it by.`,
          },
        })
      }
    }
  }

  const result = {
    checked: plan.upserts.length,
    judged: plan.judged,
    dead: plan.dead,
    verifiedDead: plan.verifiedDead,
    hidden,
    restored,
    held: plan.heldEventIds.length,
    capped: plan.cappedEventIds.length,
    byHost: plan.byHost,
  }
  console.log('[link-health]', result)
  return result
}
