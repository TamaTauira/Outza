/**
 * Empty-state rules for the three planning surfaces (audit v3 N11 + N12).
 *
 * N11: each surface's empty state leads with its OWN line (below), and
 * the shared "Three ways to keep a plan" explainer may appear only on
 * the FIRST of the three surfaces a member ever sees empty — once per
 * account, whichever surface that is. The seen state follows the
 * codebase's per-account client pattern (the same `:user:<id>` key
 * shape as saved reminders in lib/saved.ts and the itinerary flags in
 * lib/itinerary.ts): one key per account, a separate guest bucket for
 * signed-out visitors, and never a key shared across accounts on one
 * device. The explainer key deliberately carries NO surface segment —
 * seeing it on any one surface spends it for all three.
 *
 * The showing is spent only when the explainer actually becomes
 * visible on a genuinely empty, fully loaded surface
 * (explainerShouldShow): the surfaces pass a ready signal from their
 * data hooks, because useSaved/useItinerary start as empty arrays and
 * only populate when their first sync lands — spending on that initial
 * render would burn the one showing on a flash the member never sees.
 *
 * N12: example content on each surface collapses to a single
 * dismissible example card. The card is gone for good once the surface
 * has EVER held a real item of the member's own: the first real item
 * sets a per-account, per-surface latch (exampleHasRealKey), so
 * emptying the surface again never brings the example back. It is
 * also gone once the member dismisses it — and that dismissal
 * persists per account AND per surface, so clearing the Saved example
 * does not clear the Itinerary one.
 */

export type PlanningSurface = 'saved' | 'itinerary' | 'together'

/** Each surface's own empty-state line (audit v3 N11, exact copy). */
export const SURFACE_LINES: Record<PlanningSurface, string> = {
  saved: 'Everything you bookmark lives here.',
  itinerary: 'Your day, stop by stop.',
  together: 'Plan it with your crew — shortlist, vote, share.',
}

const EXPLAINER_KEY_PREFIX = 'vp-planning-explainer-v2'
const EXAMPLE_KEY_PREFIX = 'vp-example-card-v1'

/** The pre-N11 explainer's global key. It is honoured ONLY for the
 * guest bucket (see explainerMayShow): the flag was written by
 * whichever visitor used this device under the old build, so letting
 * it suppress a signed-in account's showing would leak one account's
 * spend across every other account on the device. A signed-in
 * account's showing is governed by its own per-account v2 key alone. */
export const LEGACY_EXPLAINER_SEEN_KEY = 'vp-planning-explainer-v1'

function scopeOf(userId: string | null | undefined): string {
  return userId ? `user:${userId}` : 'guest'
}

/**
 * The seen-once key for the shared explainer: scoped to one account
 * (guests get the device guest bucket), identical for all three
 * surfaces — that sameness IS the seen-once-across-surfaces rule.
 */
export function explainerSeenKey(userId: string | null | undefined): string {
  return `${EXPLAINER_KEY_PREFIX}:${scopeOf(userId)}`
}

/** The example-card dismissal key: per account AND per surface. */
export function exampleDismissedKey(userId: string | null | undefined, surface: PlanningSurface): string {
  return `${EXAMPLE_KEY_PREFIX}:${scopeOf(userId)}:${surface}`
}

/**
 * The example-card "has had a real item" latch key: per account AND
 * per surface, in the same vp-example-card-v1 namespace as the
 * dismissal key. Set the first time real data is observed for that
 * account + surface; once set, the example card never returns on that
 * surface, even if the surface empties again.
 */
export function exampleHasRealKey(userId: string | null | undefined, surface: PlanningSurface): string {
  return `${EXAMPLE_KEY_PREFIX}:${scopeOf(userId)}:${surface}:has-real`
}

/**
 * Whether the shared explainer may show: only when this account has
 * not seen it on any surface yet under its per-account key. The
 * legacy global flag counts as a spend ONLY where it cannot cross
 * accounts — the guest bucket (`legacyApplies` is true only signed
 * out). For a signed-in account the legacy flag is ignored: account
 * A's old-build showing must not deny account B its one showing.
 */
export function explainerMayShow(seenScoped: boolean, seenLegacy: boolean, legacyApplies: boolean): boolean {
  return !seenScoped && !(legacyApplies && seenLegacy)
}

/**
 * Whether the explainer may become visible — and spend its one
 * showing — right now: the surface's data must have actually loaded
 * (`ready`) AND the member must be allowed a showing. Before the data
 * loads, an empty list may just be the not-yet-synced initial state,
 * so nothing renders and nothing is spent.
 */
export function explainerShouldShow(ready: boolean, seenScoped: boolean, seenLegacy: boolean, legacyApplies: boolean): boolean {
  return ready && explainerMayShow(seenScoped, seenLegacy, legacyApplies)
}

/**
 * Whether a surface's example card renders (audit v3 N12): never once
 * the surface holds a real item of the member's own, never once it
 * has EVER held one (the hasHadRealItem latch — removing the last
 * real item does not resurrect the example), and never after the
 * member dismissed it.
 */
export function exampleCardVisible(hasRealItem: boolean, dismissed: boolean, hasHadRealItem = false): boolean {
  return !hasRealItem && !dismissed && !hasHadRealItem
}
