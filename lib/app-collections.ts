/**
 * Shared core for the native app's collections door
 * (app/api/app/v1/me/collections).
 *
 * The collections themselves, their snapshot sanitisation and
 * their held-back/cancelled/hidden judgement on read are the
 * website's, unchanged: the app door delegates to the web
 * handlers in app/api/me/collections/route.ts with the bearer
 * user standing in for the cookie session, so an app collection
 * and a web collection are the same UserCollection row and the
 * whole-collection upsert / version-checked delete semantics
 * (stale_version, quarantined_truncated, collection_limit, the
 * 100-collection and 500-event caps, snapshot re-judging from
 * the live row) cannot drift between surfaces.
 *
 * What this module adds is the app door's own posture, mirroring
 * the follow doors (lib/app-follows):
 *
 * - Age: ADDING to a collection (creating one, or filing an
 *   event that is not already in it) is a stated preference, so
 *   an undeclared-age account must declare first and a declared
 *   under-15 cannot add. Taking things away is never gated: a
 *   delete, and an upsert whose event ids are a subset of what
 *   is already stored (a removal, or a rename riding one), pass
 *   without the gate — a preference can always be taken back.
 * - Rate: writes are capped per person per hour (below), so a
 *   runaway client cannot churn whole-collection upserts; reads
 *   are the account's own list and are not capped here.
 */

import { ageState, conservativeAge, MIN_AGE, type AgeState } from '@/lib/profile-shared'

/** Collection writes allowed per signed-in person per hour. */
export const COLLECTIONS_WRITE_HOUR_CAP = 120

export type CollectionsAgeRefusal = {
  status: 403
  code: 'age_declaration_required' | 'below_minimum_age'
  error: string
  ageState: AgeState
}

/**
 * Whether this account may ADD to a collection. Null means it
 * may: declared adults and declared 15–17-year-olds. Removals
 * and deletes never consult this.
 */
export function collectionsAgeGate(
  birthYear: number | null | undefined,
  now = new Date(),
): CollectionsAgeRefusal | null {
  const state = ageState(birthYear, now)
  if (state === 'unascertained') {
    return {
      status: 403,
      code: 'age_declaration_required',
      error: 'Tell us the year you were born before adding to a collection.',
      ageState: state,
    }
  }
  if (typeof birthYear === 'number' && conservativeAge(birthYear, now) < MIN_AGE) {
    return {
      status: 403,
      code: 'below_minimum_age',
      error: `You need to be ${MIN_AGE} or older to use VibePeep.`,
      ageState: state,
    }
  }
  return null
}

export type CollectionsWriteKind =
  /** { deleteId } — never age-gated. */
  | 'delete'
  /** Upsert adding nothing new (removal / rename of a stored
   *  collection) — never age-gated. */
  | 'removal'
  /** Upsert creating a collection or filing a new event —
   *  age-gated. */
  | 'addition'
  /** Not a recognisable write: the web handler answers its own
   *  400/409; the gate does not pre-empt its error shape. */
  | 'invalid'

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** The collection id an upsert names, or null. Same charset and
 *  bound the web handler enforces. */
export function upsertCollectionId(body: unknown): string | null {
  const collection = record(record(body)?.collection)
  const id = collection?.id
  return typeof id === 'string' && /^[\w-]{1,80}$/.test(id) ? id : null
}

/**
 * Classify a collections write for the age gate. `storedEventIds`
 * is the event-id set of the collection the upsert names, or
 * null when no such collection is stored (a create). An upsert
 * is a removal only when every event it carries is already
 * stored; anything else — a new event, a malformed event entry,
 * a create — is an addition and takes the gate. Fail-closed:
 * doubt classifies as addition, never as removal.
 */
export function classifyCollectionsWrite(
  body: unknown,
  storedEventIds: ReadonlySet<string> | null,
): CollectionsWriteKind {
  const b = record(body)
  if (!b) return 'invalid'
  if (typeof b.deleteId === 'string' && b.deleteId) return 'delete'
  const collection = record(b.collection)
  if (!collection || !upsertCollectionId(body)) return 'invalid'
  if (!Array.isArray(collection.events)) return 'invalid'
  if (!storedEventIds) return 'addition'
  for (const raw of collection.events) {
    const event = record(raw)
    if (!event || typeof event.id !== 'string' || !storedEventIds.has(event.id)) {
      return 'addition'
    }
  }
  return 'removal'
}

/** Stored snapshot ids from a UserCollection.events JSON value,
 *  defensively: malformed storage yields the ids that are
 *  readable, and the web handler's quarantine rules still judge
 *  the write itself. */
export function storedEventIds(events: unknown): Set<string> {
  const ids = new Set<string>()
  if (!Array.isArray(events)) return ids
  for (const raw of events) {
    const event = record(raw)
    if (event && typeof event.id === 'string') ids.add(event.id)
  }
  return ids
}
