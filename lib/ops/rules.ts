/**
 * Pure auto-resolve rules. Callers load rows and apply effects.
 * Protests and rallies stay hidden. A bot never hard-deletes a row.
 */
import { createHash } from 'node:crypto'

import { isRally, listingModeration, needsModeration, nonPublicTitle } from '@/lib/listing-moderation'
import { isFreeMail } from '@/lib/trust'
import { clamp01, type Ruling, type Thresholds, DEFAULT_THRESHOLDS } from '@/lib/ops/types'

export { DEFAULT_THRESHOLDS }

const HOST_SOURCE: [RegExp, string][] = [
  [/ticketmaster\./i, 'ticketmaster'],
  [/humanitix\./i, 'humanitix'],
  [/moshtix\./i, 'moshtix'],
  [/oztix\./i, 'oztix'],
  [/ticketek\./i, 'ticketek'],
  [/eventbrite\./i, 'eventbrite'],
  [/cityofsydney\.nsw\.gov\.au/i, 'cityofsydney'],
  [/brisbane\.qld\.gov\.au/i, 'brisbanecouncil'],
  [/frontiertouring\./i, 'frontier'],
]

export function sourceFromUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const host = new URL(url).hostname.toLowerCase()
    return HOST_SOURCE.find(([re]) => re.test(host))?.[1] ?? null
  } catch {
    return null
  }
}

function act(action: string, reason: string, confidence: number, actor: 'bot:rules' | 'bot:ai' = 'bot:rules', extra: { highRisk?: boolean; patch?: Record<string, unknown> } = {}): Ruling {
  return { outcome: 'act', action, reason, confidence: clamp01(confidence), actor, ...extra }
}

function digest(summary: string, reason: string, confidence: number, approveAction: string, declineAction: string): Ruling {
  return { outcome: 'digest', summary, reason, confidence: clamp01(confidence), approveAction, declineAction }
}

export function ruleExpiredHidden(input: { past: boolean }): Ruling {
  if (!input.past) return { outcome: 'skip', reason: 'Listing is still upcoming.' }
  return act('close-audit', 'Event already past. The row stays in the database.', 1)
}

export function ruleMissingCoords(input: {
  hasPin: boolean
  geocoded: { lat: number; lng: number } | null
  failures: number
  centroid: { lat: number; lng: number } | null
  /** Promoted or organiser-owned listings stay with a person for any placement decision. */
  promoted?: boolean
}): Ruling {
  if (input.hasPin) return act('close-audit', 'A pin is already stored.', 0.99)
  if (input.promoted) {
    return digest(
      'Promoted or organiser-owned venue. Approve closes the flag and leaves the listing as it is. Decline leaves it in the queue.',
      'A protected venue stays with a person.',
      0.3,
      'close-audit',
      'leave-open',
    )
  }
  if (input.geocoded) {
    return act('set-coords', 'Geocode placed the venue. The listing stays.', 0.88, 'bot:rules', {
      patch: { lat: input.geocoded.lat, lng: input.geocoded.lng },
    })
  }
  const failures = Math.max(0, input.failures)
  if (failures >= 3 && input.centroid) {
    return act('set-centroid', 'Geocode failed three times. Using the suburb centroid. The pin is approximate.', 0.62, 'bot:rules', {
      patch: { lat: input.centroid.lat, lng: input.centroid.lng },
    })
  }
  if (failures >= 3) {
    return act('close-audit', 'Geocode failed three times and there is no suburb centroid. The flag is closed; the listing stays unpinned and geocoding keeps retrying in the background.', 0.6)
  }
  return { outcome: 'skip', reason: 'Geocode will be tried again.' }
}

export type SourceFreshness = { source: string; refreshedAt: string | null }

/** Normalise one clock reading from a conflict detail to HH:MM, or
 *  null when it is not a real time of day. Accepts the shapes
 *  fieldConflicts emits (stored listing times, e.g. "19:30",
 *  "7:30pm") and rejects nonsense like "99:99". */
function conflictClock(raw: string): string | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?$/i.exec(raw.trim())
  if (!m) return null
  let hour = Number(m[1])
  const minute = Number(m[2])
  const second = m[3] ? Number(m[3]) : 0
  if (minute > 59 || second > 59) return null
  const suffix = m[4]?.toLowerCase()
  if (suffix) {
    if (hour < 1 || hour > 12) return null
    if (suffix === 'pm' && hour !== 12) hour += 12
    if (suffix === 'am' && hour === 12) hour = 0
  } else if (hour > 23) return null
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/**
 * The identity of a TIME_CONFLICT disagreement: the conflicting
 * start/end times, and nothing else. The detail text embeds the
 * kept listing's title and can gain or lose venue/status conflicts,
 * so exact-detail matching reset the repeat count on any title edit
 * or extra conflict. Keying on the times alone survives those edits
 * (and a kept/dissenting swap: each pair is sorted). A detail with
 * no parseable time/end conflict — the venue-hours flavour, or a
 * venue/status-only disagreement — falls back to a flavour key, so
 * repeats for the same event still count together.
 */
export function timeConflictIdentity(detail: string | null | undefined): string {
  const text = detail ?? ''
  const parts: string[] = []
  const re = /\b(time|end)\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?)\s+vs\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?)/gi
  for (const m of text.matchAll(re)) {
    const a = conflictClock(m[2])
    const b = conflictClock(m[3])
    if (a && b && a !== b) parts.push(`${m[1].toLowerCase()}:${[a, b].sort().join('vs')}`)
  }
  if (parts.length) return [...new Set(parts)].sort().join(';')
  return /outside .* hours/i.test(text) ? 'hours' : 'event'
}

/**
 * How many prior TIME_CONFLICT rows for the same disagreement
 * (same timeConflictIdentity) were dismissed inside the window.
 * The window runs from dismissal time (reviewedAt, stamped when
 * the row is closed) — a row created 8 days ago and dismissed
 * yesterday is a dismissal in the last 7 days. Rows dismissed
 * before reviewedAt was stamped fall back to createdAt.
 */
export function countRepeatTimeConflicts(
  rows: { detail: string | null; createdAt: Date; reviewedAt?: Date | null }[],
  currentDetail: string | null | undefined,
  now: Date,
  windowDays = 7,
): number {
  const identity = timeConflictIdentity(currentDetail)
  const cutoff = now.getTime() - windowDays * 86_400_000
  return rows.filter((row) => {
    if (timeConflictIdentity(row.detail) !== identity) return false
    const dismissedAt = (row.reviewedAt ?? row.createdAt).getTime()
    return dismissedAt >= cutoff && dismissedAt <= now.getTime()
  }).length
}

export type TimeConflictDigestItem = {
  targetId: string
  status: string
  createdAt: Date
  resolvedAt: Date | null
  payload: unknown
}

/**
 * Event-level TIME_CONFLICT digest dedupe. Quality-pass re-mints a
 * fresh audit row for the same disagreement once the prior row ages
 * out of its seen window, and per-row dedupe cannot see across row
 * ids — so the same disagreement could be digested on every pass,
 * including after the owner declined it. This decides, from the
 * digest items already on file for the event's disagreement
 * (payload eventId + timeConflictIdentity; items minted before the
 * identity was recorded match on event alone):
 *
 * - 'skip-self': the waiting/decided item is this row's own — leave
 *   the row as it is (waiting, or left open by a decline) and do not
 *   re-digest it inside the window.
 * - 'close-sibling': another row's item already covers this
 *   disagreement — close this surplus row, mirroring the duplicate
 *   pair guard, so the disagreement is decided once.
 * - null: nothing recent covers it; digest as usual.
 *
 * An item still QUEUED/OPEN suppresses at any age (it is already
 * waiting on the owner). A decided item (APPROVED / DECLINED /
 * HANDLED) suppresses for `windowDays` from when it was decided
 * (resolvedAt), falling back to creation time.
 */
export function timeConflictDigestSuppression(
  items: TimeConflictDigestItem[],
  input: { eventId: string; identity: string; exceptTargetId: string; now?: Date; windowDays?: number },
): 'skip-self' | 'close-sibling' | null {
  const now = input.now ?? new Date()
  const cutoff = now.getTime() - (input.windowDays ?? 30) * 86_400_000
  let sibling = false
  for (const item of items) {
    const payload = item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload)
      ? (item.payload as Record<string, unknown>)
      : {}
    if (payload.eventId !== input.eventId) continue
    const recorded = typeof payload.timeConflictIdentity === 'string' ? payload.timeConflictIdentity : null
    if (recorded !== null && recorded !== input.identity) continue
    const waiting = item.status === 'QUEUED' || item.status === 'OPEN'
    const decidedAt = (item.resolvedAt ?? item.createdAt).getTime()
    if (!waiting && decidedAt < cutoff) continue
    if (item.targetId === input.exceptTargetId) return 'skip-self'
    sibling = true
  }
  return sibling ? 'close-sibling' : null
}


export function ruleTimeConflict(input: {
  kind: 'sources' | 'hours'
  ticketUrl?: string | null
  organiserUrl?: string | null
  sources: SourceFreshness[]
  thresholds?: Thresholds
  /**
   * How many TIME_CONFLICT flags for this event's same disagreement
   * (same conflicting times — timeConflictIdentity, not exact detail
   * text) were already dismissed in the last 7 days, counted from
   * dismissal time. A source that keeps dissenting on the same start
   * time is not a one-off disagreement to auto-close unseen: at three
   * prior dismissals the flag goes to the ops digest for a person
   * instead of being closed again.
   */
  repeatCount?: number
}): Ruling {
  const thresholds = input.thresholds ?? DEFAULT_THRESHOLDS
  const repeats = Math.max(0, input.repeatCount ?? 0)
  if (repeats >= 3) {
    return digest(
      `The same ${input.kind === 'hours' ? 'venue-hours' : 'start-time'} disagreement has already been dismissed ${repeats} times in the last 7 days and keeps coming back, so it was not closed unseen again. Approve closes the flag and keeps the current listing. Decline leaves it in the queue.`,
      'Repeated time-conflict dissent on the same times needs a person, not another auto-dismissal.',
      0.5,
      'close-audit',
      'leave-open',
    )
  }
  if (input.kind === 'hours') {
    // Approve and decline both closed the flag and changed nothing, so
    // there is no decision for a person to make. Hours data is advisory.
    return act('close-audit', 'The start time sits outside the venue hours on file. Venue hours data is advisory, so the listing is unchanged and the flag is closed.', 0.9)
  }
  const named = sourceFromUrl(input.organiserUrl) ?? sourceFromUrl(input.ticketUrl)
  const known = new Set(input.sources.map((row) => row.source.toLowerCase()))
  if (named && (known.size === 0 || known.has(named))) {
    return act('close-audit', `Kept the listing from ${named}, which matches the event's own link.`, 0.93, 'bot:rules', {
      patch: { source: named },
    })
  }
  const ranked = [...input.sources].filter((row) => row.refreshedAt).sort((a, b) => (
    new Date(b.refreshedAt ?? 0).getTime() - new Date(a.refreshedAt ?? 0).getTime()
  ))
  const newest = ranked[0]
  const previous = ranked[1]
  if (!newest?.refreshedAt) {
    // Both buttons closed the flag and kept the listing, so the bot
    // closes it. The stored listing is one of the two versions either
    // way, and ingest re-reads both sources hourly.
    return act('close-audit', 'Two sources disagree and neither has a clear refresh time. Keeping the current listing; the sources are re-read hourly.', 0.6)
  }
  const gap = previous?.refreshedAt ? new Date(newest.refreshedAt).getTime() - new Date(previous.refreshedAt).getTime() : 86_400_000
  const confidence = gap >= 12 * 3600_000 ? 0.8 : 0.45
  if (confidence >= thresholds.timeConflict) {
    return act('close-audit', `Kept the more recently refreshed source (${newest.source}).`, confidence, 'bot:rules', {
      patch: { source: newest.source },
    })
  }
  return act('close-audit', `The newer source is ${newest.source}, but the refresh times are close. Keeping the current listing; the sources are re-read hourly.`, confidence)
}

export function ruleDuplicateFlagged(input: { primaryPromoted: boolean; otherPromoted: boolean }): Ruling {
  if (input.primaryPromoted && input.otherPromoted) {
    return digest(
      'Both listings are promoted, so neither was merged. Approve keeps both and closes the flag. Decline hides the second as a duplicate of the first. You can undo that for 30 days.',
      'Both listings are promoted.',
      0.4,
      'keep-both',
      'link-duplicate',
    )
  }
  return act('keep-both', 'Kept both listings. One is organiser-owned or promoted, so they were not merged.', 0.97)
}

export type DeterministicPair = { action: 'link' | 'review' | 'separate'; confidence: number }

export function ruleDuplicateReview(input: {
  score: number | null
  thresholds?: Thresholds
  /** The kept listing the flag names no longer exists. Only set when an id was parsed and its lookup missed. */
  primaryGone?: boolean
  /** Either listing is organiser-owned or promoted right now. */
  protectedPair?: boolean
  /** The deterministic matcher's verdict on the same pair, when it could be computed. */
  det?: DeterministicPair | null
  /** Distinct days on which the model failed to score this pair, today included. */
  modelFailedDays?: number
  /** The flag detail did not name a kept listing, so neither the model nor
   *  the deterministic matcher was ever run on this pair. Distinct from a
   *  model failure: no score was attempted at all. */
  scoreNotAttempted?: boolean
}): Ruling {
  const thresholds = input.thresholds ?? DEFAULT_THRESHOLDS
  if (input.primaryGone) {
    // Linking is impossible: there is nothing to link to. Dismissing the
    // flag changes nothing, and the pair is re-flagged if both listings
    // ever coexist again.
    return act('dismiss-duplicate', 'The listing this pair was flagged against is gone, so there is nothing to link to. The flag is dismissed; the listing is unchanged.', 0.9)
  }
  if (input.protectedPair) {
    // Protection is re-checked at decision time, not just flag time: a
    // listing claimed or promoted since the flag was raised is never
    // auto-merged or auto-dismissed.
    return digest(
      'One of these listings is organiser-owned or promoted. Approve links the second listing as a duplicate. Decline leaves both public.',
      'A protected listing is in this pair.',
      0.5,
      'link-duplicate',
      'dismiss-duplicate',
    )
  }
  const det = input.det ?? null
  // Deterministic strength: a link verdict, or a review verdict at the
  // corroborate band (85+) leans link; a separate verdict leans separate;
  // a weaker review verdict is the grey zone.
  const detLink = !!det && (det.action === 'link' || (det.action === 'review' && det.confidence >= 85))
  const detSeparate = !!det && det.action === 'separate'
  if (input.score == null || !Number.isFinite(input.score)) {
    if (input.scoreNotAttempted && !detLink && !detSeparate) {
      // No score was attempted: the flag names no kept listing, so there
      // was nothing to score against and nothing for the deterministic
      // matcher to run on. The copy must not claim the model failed on
      // two days — it was never asked. Both actions close the flag
      // (dismiss-duplicate): without a named listing there is no link to
      // approve, and an Approve that silently did nothing while the flag
      // stayed open would bring the item straight back.
      return digest(
        'No score was attempted for this pair: the flag does not name the listing it was compared against, so neither the model nor the deterministic matcher could run. Approve closes the flag without linking them. Decline closes the flag and leaves both public.',
        'The flag does not name a kept listing, so no score was attempted.',
        0.5,
        'dismiss-duplicate',
        'dismiss-duplicate',
      )
    }
    // The model did not score. The deterministic matcher is the floor,
    // on the same bands the scored path uses: its link-grade verdicts
    // (link, or review at the corroborate band) link, its separate
    // verdicts dismiss, its grey zone waits for the model, and only
    // repeated model failure on separate days sends the pair to a person.
    if (detLink) {
      return act('link-duplicate', `The model did not score this pair. The deterministic matcher links them (score ${det?.confidence}). The duplicate row stays in the database and drops off public boards.`, (det?.confidence ?? 90) / 100)
    }
    if (det?.action === 'separate') {
      return act('dismiss-duplicate', `The model did not score this pair. The deterministic matcher keeps them separate (score ${det.confidence}). Both stay public.`, clamp01(1 - det.confidence / 100))
    }
    if ((input.modelFailedDays ?? 0) >= 2) {
      return digest(
        'The model did not score this pair on two separate days, and the deterministic matcher is not decisive. Approve links the second listing as a duplicate and keeps the row. Decline leaves both public and closes the flag.',
        'No similarity score after repeated attempts.',
        0.5,
        'link-duplicate',
        'dismiss-duplicate',
      )
    }
    return { outcome: 'skip', reason: 'No model score yet and the deterministic match is in the grey zone. The model will be tried again on a later run.' }
  }
  const score = clamp01(input.score)
  const llmLink = score >= thresholds.duplicateLink
  const llmDismiss = score <= thresholds.duplicateDismiss
  if (det) {
    if (llmLink && detSeparate) {
      return digest(
        `The model scores this pair ${score.toFixed(2)} (same listing), but the deterministic matcher keeps them separate. Approve links the second listing as a duplicate. Decline leaves both public.`,
        'Model and deterministic matcher disagree.',
        score,
        'link-duplicate',
        'dismiss-duplicate',
      )
    }
    if (llmDismiss && detLink) {
      return digest(
        `The model scores this pair ${score.toFixed(2)} (different listings), but the deterministic matcher links them. Approve links the second listing as a duplicate. Decline leaves both public.`,
        'Model and deterministic matcher disagree.',
        score,
        'link-duplicate',
        'dismiss-duplicate',
      )
    }
    if (llmLink && detLink) {
      return act('link-duplicate', `Same listing (model ${score.toFixed(2)}; the deterministic matcher agrees). The duplicate row stays in the database and drops off public boards.`, score, 'bot:ai')
    }
    if (llmDismiss && detSeparate) {
      return act('dismiss-duplicate', `Not the same listing (model ${score.toFixed(2)}; the deterministic matcher agrees). Both stay public.`, score, 'bot:ai')
    }
    if (llmLink || llmDismiss) {
      return digest(
        `Similarity ${score.toFixed(2)} is decisive for the model, but the deterministic matcher is not sure. Approve links the second listing as a duplicate. Decline leaves both public.`,
        'Only one scorer is decisive.',
        score,
        'link-duplicate',
        'dismiss-duplicate',
      )
    }
  } else {
    if (llmLink) {
      return act('link-duplicate', `Same listing (similarity ${score.toFixed(2)}). The duplicate row stays in the database and drops off public boards.`, score, 'bot:ai')
    }
    if (llmDismiss) {
      return act('dismiss-duplicate', `Not the same listing (similarity ${score.toFixed(2)}). Both stay public.`, score, 'bot:ai')
    }
  }
  return digest(
    `Similarity ${score.toFixed(2)} is between the thresholds. Approve links the second listing as a duplicate. Decline leaves both public.`,
    'Similarity is not decisive.',
    score,
    'link-duplicate',
    'dismiss-duplicate',
  )
}

export type HeldAi = { label: 'harm' | 'rally' | 'ordinary' | 'unsure'; confidence: number; highRisk?: boolean } | null


/**
 * The listing family a safety-hold notification belongs to. One source
 * listing arrives as one event row per occurrence (a multi-date course,
 * a daily protest), and every row is held and ruled on separately — but
 * to the owner it is one item, so the notification dedupe keys on the
 * family (normalised title + venue + city), never on the row id. Keyed
 * on the row id, the guard let each of the 8 rows of one course send its
 * own identical email (the 12 Dec 2026 flood, 118 emails in total).
 */
export function safetyHoldFamilyKey(input: { title: string; venueName?: string | null; city?: string | null }): string {
  const norm = (value: string | null | undefined) => (value ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
  const basis = [norm(input.title), norm(input.venueName), norm(input.city)].join('|')
  return `fam_${createHash('sha256').update(basis).digest('hex').slice(0, 32)}`
}

export function ruleHeldEvent(input: {
  title: string
  description?: string | null
  past: boolean
  ai?: HeldAi
  thresholds?: Thresholds
}): Ruling {
  const thresholds = input.thresholds ?? DEFAULT_THRESHOLDS
  if (input.past) return act('close-past', 'Past-dated held listing. It stays hidden and leaves the review pile.', 0.99)
  if (needsModeration(input.title, input.description)) {
    return act('keep-hidden', 'Hate, violence, weapons, self-harm, or a scam cue. The listing stays hidden.', 0.99, 'bot:rules', { highRisk: true })
  }
  if (isRally(input.title, input.description)) {
    return act('keep-hidden', 'Protests and rallies stay hidden.', 0.99)
  }
  if (nonPublicTitle(input.title)) {
    return act('keep-hidden', 'The title itself is a vendor form or a residents-only page, not a public listing. It stays hidden.', 0.95)
  }
  const fresh = listingModeration(input.title, input.description)
  if (fresh.moderationStatus === 'hidden') {
    return act('keep-hidden', 'Junk or off-board wording. The listing stays hidden.', 0.9)
  }
  const ai = input.ai
  if (ai?.label === 'harm' || ai?.highRisk) {
    return act('keep-hidden', 'The model rated this high-risk. The listing stays hidden.', Math.max(ai.confidence, 0.9), 'bot:ai', { highRisk: true })
  }
  if (ai?.label === 'rally') return act('keep-hidden', 'The model read this as a protest or rally. It stays hidden.', ai.confidence, 'bot:ai')
  if (ai?.label === 'ordinary' && ai.confidence >= thresholds.heldApprove) {
    return act('publish', 'Ordinary class, trivia, talk, or similar. Publishing it.', ai.confidence, 'bot:ai')
  }
  if (ai && ai.label !== 'ordinary') {
    return digest(
      'The model was not confident. Approve publishes the listing. Decline keeps it hidden.',
      'Low confidence classification.',
      ai.confidence,
      'publish',
      'keep-hidden',
    )
  }
  if (ai?.label === 'ordinary') {
    return digest(
      'The model thinks this is ordinary, but the confidence is under the threshold. Approve publishes it. Decline keeps it hidden.',
      'Low confidence classification.',
      ai.confidence,
      'publish',
      'keep-hidden',
    )
  }
  if (!fresh.hidden && fresh.moderationStatus === 'approved') {
    return act('publish', 'Ordinary listing. The current filter would not hold it.', 0.94)
  }
  return digest(
    'A person needs to say whether this held listing is ordinary. Approve publishes it. Decline keeps it hidden.',
    'No model classification.',
    0.5,
    'publish',
    'keep-hidden',
  )
}

export type SourceLook = {
  ok: boolean
  cancelled?: boolean
  date?: string | null
  missing?: boolean
}

export function ruleEventReport(input: {
  reason: string
  source: SourceLook | null
  score?: number | null
  summary?: string | null
  /** Distinct days the source page has failed to load, today included. */
  readFailures?: number
  thresholds?: Thresholds
}): Ruling {
  if (input.reason === 'DUPLICATE') return ruleDuplicateReview({ score: input.score ?? null, thresholds: input.thresholds })
  if (input.reason === 'OTHER') {
    const summary = (input.summary ?? '').trim() || 'A visitor described a problem that needs a person.'
    return digest(
      `${summary} Approve marks the report resolved. Decline dismisses it. The listing is unchanged either way.`,
      'Report needs a person.',
      0.4,
      'close-report-resolved',
      'close-report-dismissed',
    )
  }
  if (!input.source || !input.source.ok) {
    if ((input.readFailures ?? 0) >= 3) {
      return act('close-report-dismissed', 'The source page could not be read on three separate days. The report is dismissed; it can be re-filed.', 0.7)
    }
    return digest(
      'The source page could not be read. Approve marks the report resolved. Decline dismisses it.',
      'Source page was not available.',
      0.35,
      'close-report-resolved',
      'close-report-dismissed',
    )
  }
  if (input.reason === 'CANCELLED') {
    if (input.source.cancelled || input.source.missing) {
      return act('set-status', 'The source page confirms the listing is cancelled or gone.', 0.92, 'bot:rules', { patch: { status: 'CANCELLED' } })
    }
    return act('close-report-dismissed', 'Source still shows the original listing.', 0.9)
  }
  if (input.reason === 'WRONG_DATE') {
    if (input.source.date) {
      return act('set-date', 'The source page shows a different date. Updating the listing to that date.', 0.86, 'bot:rules', { patch: { date: input.source.date } })
    }
    return act('close-report-dismissed', 'Source still shows the original date.', 0.88)
  }
  if (input.reason === 'BROKEN_LINK') {
    if (input.source.missing) return act('close-report-resolved', 'The source page is gone. The listing stays in the database.', 0.84)
    return act('close-report-dismissed', 'Source still shows the original page.', 0.9)
  }
  return digest(
    'This report is outside the automatic checks. Approve marks it resolved. Decline dismisses it.',
    'Unhandled report reason.',
    0.3,
    'close-report-resolved',
    'close-report-dismissed',
  )
}

export function ruleClaim(input: {
  email: string
  organiserUrls: (string | null | undefined)[]
  emailVerified: boolean
  hasEvidence: boolean
  dispute: boolean
  promoted: boolean
  domainMatches: boolean
  /** Another claim for the same listing or venue is also open. */
  competing?: boolean
}): Ruling {
  if (input.dispute || input.promoted) {
    return digest(
      input.dispute
        ? 'This is a dispute about who manages the listing. Approve grants the claim. Decline rejects it.'
        : 'This listing is promoted or paid. Approve grants the claim. Decline rejects it.',
      input.dispute ? 'Dispute stays with a person.' : 'Paid listing stays with a person.',
      0.3,
      'approve-claim',
      'reject-claim',
    )
  }
  if (input.competing) {
    // Two open claims for the same listing are a dispute in substance,
    // even when each claimant individually looks legitimate.
    return digest(
      'More than one claim is open for this listing. Approve grants this claim. Decline rejects it.',
      'Competing claims need a person.',
      0.4,
      'approve-claim',
      'reject-claim',
    )
  }
  const hostMatches = input.domainMatches || organiserHostMatches(input.email, input.organiserUrls)
  if (hostMatches || input.emailVerified) {
    const why = input.emailVerified ? 'A verification code was used for this claim.' : 'The claimant domain matches the organiser link.'
    return act('approve-claim', why, 0.93)
  }
  if (!input.hasEvidence) {
    // Evidence first for every unmatched claim, not just free-mail:
    // nobody is granted anything, and the claimant gets the next step
    // instead of the owner getting another queue item.
    return act('request-evidence', 'No domain match and no evidence on file. Asking for evidence before anyone decides. No template is sent until one is approved.', 0.8)
  }
  return digest(
    'The claim comes with evidence but does not match a work domain or a used verification code. Approve grants it. Decline rejects it.',
    'Claim with evidence needs a person.',
    0.45,
    'approve-claim',
    'reject-claim',
  )
}

function organiserHostMatches(email: string, urls: (string | null | undefined)[]): boolean {
  if (isFreeMail(email)) return false
  const domain = email.split('@')[1]?.toLowerCase()
  if (!domain) return false
  return urls.some((url) => {
    const source = sourceFromUrl(url)
    if (source) return false
    try {
      const host = new URL(String(url)).hostname.toLowerCase().replace(/^www\./, '')
      return host === domain || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`)
    } catch {
      return false
    }
  })
}

export const SAFE_VENUE_FIELDS = new Set([
  'hoursNote', 'openTime', 'closeTime', 'description', 'website', 'instagram', 'facebook', 'gettingThere', 'announcement',
])

export const IMAGE_VENUE_FIELDS = new Set(['logoUrl', 'photos'])

export function ruleVenueProfile(input: { field: string; verifiedManager: boolean; imageSuspect: boolean }): Ruling {
  const field = input.field
  if (!input.verifiedManager) {
    return digest(
      `Change to ${field} is not from a verified manager. Approve applies it. Decline rejects it.`,
      'Manager is not verified.',
      0.4,
      'apply-venue-field',
      'reject-venue-change',
    )
  }
  if (IMAGE_VENUE_FIELDS.has(field)) {
    if (input.imageSuspect) {
      // Low stakes and reversible: a verified manager owns the call.
      // The decision joins the spot-check sample pool like every bot act.
      return act('apply-venue-field', `Verified manager updated ${field}. The image looks like a placeholder, but a verified manager owns the call.`, 0.7)
    }
    return act('apply-venue-field', `Verified manager updated ${field}. The image check passed.`, 0.86)
  }
  if (SAFE_VENUE_FIELDS.has(field)) {
    return act('apply-venue-field', `Verified manager updated ${field}.`, 0.9)
  }
  return digest(
    `Change to ${field} (name, address, or another sensitive field). Approve applies it. Decline rejects it.`,
    'Sensitive venue field.',
    0.4,
    'apply-venue-field',
    'reject-venue-change',
  )
}

/** Historical rows stay untouched until a person approves the backlog run. */
export function shouldResolveExisting(createdAt: Date, liveSince: Date, allowBacklog: boolean): boolean {
  if (allowBacklog) return true
  return createdAt.getTime() >= liveSince.getTime()
}
