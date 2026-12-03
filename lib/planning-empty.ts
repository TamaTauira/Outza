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
 * N12: example content on each surface collapses to a single
 * dismissible example card. The card is gone for good once the surface
 * holds a real item (driven by the real data state at render time, via
 * exampleCardVisible) or once the member dismisses it — and that
 * dismissal persists per account AND per surface, so clearing the
 * Saved example does not clear the Itinerary one.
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

/** The pre-N11 explainer's global key. A member who already saw or
 * dismissed the explainer under the old global flag has spent their
 * one showing — the new per-account key must not resurrect it. */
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
 * Whether the shared explainer may show: only when this account has
 * not seen it on any surface yet — under the per-account key or under
 * the legacy global one.
 */
export function explainerMayShow(seenScoped: boolean, seenLegacy: boolean): boolean {
  return !seenScoped && !seenLegacy
}

/**
 * Whether a surface's example card renders (audit v3 N12): never once
 * the surface holds a real item of the member's own (first real save /
 * stop / plan removes it permanently, from the data itself), and never
 * after the member dismissed it.
 */
export function exampleCardVisible(hasRealItem: boolean, dismissed: boolean): boolean {
  return !hasRealItem && !dismissed
}
