import { z } from 'zod'

/**
 * Shared request-boundary schemas for the PUBLIC / unauthenticated route
 * families (Phase 1 F-19, Phase 2 B-7, tranche 1 — Job 12).
 *
 * Before this module, every public route validated its body/query by hand,
 * field by field. The hand-rolled checks were mostly sound and no
 * mass-assignment incident was found (handlers pick fields explicitly —
 * verified by a spread sweep over every public route in this tranche), but
 * nothing made that systematic. These schemas are that layer:
 *
 *  - Every schema's parsed output is an explicit picked object. Handlers
 *    consume the parsed result, never the raw body, so a new field a caller
 *    adds cannot silently flow into a Prisma write.
 *  - `.strict()` (reject unknown keys) is used where the caller is the
 *    first-party browser client and the field set is closed and known from
 *    the client call sites.
 *  - The default (strip unknown keys) is used for beacons and other
 *    evolving payloads, where a first-party client may legitimately add
 *    fields over time and rejecting them would break live traffic; each
 *    such schema carries a comment saying why strict was not safe there.
 *  - Schemas encode what the handlers accept today: field names, types and
 *    the value rules the handler or its downstream validators already
 *    apply. Length caps are generous abuse ceilings set well above any
 *    payload the first-party client sends (handlers that slice, slice far
 *    below these caps); they are not tightened business limits.
 *  - Business validation (email shape, birth-year rules, allowlist
 *    membership, …) stays in the handlers / shared validators, which keep
 *    returning their own route-specific error messages. A schema failure
 *    here means "wrong shape" and the route answers with its own
 *    invalid-input response — never with zod issue details (no internal
 *    paths or submitted values are echoed).
 *
 * Authenticated / admin / cron route families are later B-7 tranches and
 * are deliberately not covered here.
 */

const s = (max: number) => z.string().max(max)
const os = (max: number) => s(max).nullish()
const birthYear = z.union([z.string().max(10), z.number()]).nullish()
const idList = (itemMax = 200, listMax = 200) => z.array(s(itemMax)).max(listMax).nullish()

export type ParsedBody<T> = { ok: true; data: T } | { ok: false }

/** Parse an already-decoded JSON value through a schema. Never throws. */
export function parseSchema<T>(schema: z.ZodType<T>, value: unknown): ParsedBody<T> {
  const result = schema.safeParse(value)
  return result.success ? { ok: true, data: result.data } : { ok: false }
}

// ---------------------------------------------------------------------------
// Account doors (first-party forms — strict)
// ---------------------------------------------------------------------------

/** POST /api/auth/forgot-password — { email } */
export const forgotPasswordBody = z.object({ email: os(1024) }).strict()

/** POST /api/digest/subscribe — { email, birthYear, city } */
export const digestSubscribeBody = z
  .object({ email: os(1024), birthYear, city: os(100) })
  .strict()

/** POST /api/signup — the sign-up form's exact field set. */
export const signupBody = z
  .object({
    email: os(1024),
    password: os(1024),
    name: os(300),
    fullName: os(300),
    role: os(20),
    orgName: os(300),
    homeCity: os(100),
    birthYear,
    homePostcode: os(20),
    agreePromoterTerms: z.boolean().nullish(),
    digestOptIn: z.boolean().nullish(),
  })
  .strict()

// ---------------------------------------------------------------------------
// First-party public forms (strict)
// ---------------------------------------------------------------------------

/** POST /api/suggestions — { message, role?, name?, email? } */
export const suggestionsBody = z
  .object({ message: os(20000), role: os(20), name: os(1000), email: os(1024) })
  .strict()

/** POST /api/sponsorships/quote — ids are checked against the sponsorship
 *  allowlists in the route, exactly as before. */
export const sponsorshipQuoteBody = z
  .object({
    kind: os(20),
    email: os(1024),
    note: os(5000),
    inventoryId: os(100),
    planId: os(100),
    eventId: os(500),
    headline: os(500),
  })
  .strict()

/** POST /api/events/[id]/report and POST /api/local/[id]/report — the two
 *  report routes share one body shape and one validator downstream. */
export const reportBody = z
  .object({ reason: os(50), details: os(10000), email: os(1024) })
  .strict()

/** POST /api/outings — plan edits. GET query shape is below. */
export const outingsEditBody = z
  .object({
    slug: os(200),
    action: os(50),
    city: os(100),
    eventIds: idList(),
    replaceId: os(200),
  })
  .strict()

/** POST /api/itinerary/locate — stops are the caller's own itinerary stops. */
export const itineraryLocateBody = z
  .object({
    stops: z
      .array(
        z.object({ id: s(200), query: os(1000), city: os(100) }).strict(),
      )
      .max(100)
      .nullish(),
  })
  .strict()

/** POST /api/together — plan creation (lib/together-server createPlan). */
export const togetherCreateBody = z
  .object({
    name: os(500),
    city: os(100),
    planDate: os(50),
    eventIds: idList(),
    surface: os(50),
  })
  .strict()

/**
 * POST /api/community — guest community submissions. The field set is the
 * community submit form's Fields type plus the imageUrl/startedAt the form
 * adds at send time; lib/community-shared parseCommunity remains the
 * business validator and picks the fields it stores.
 */
export const communityBody = z
  .object({
    company: os(500),
    communityKey: os(100),
    title: os(1000),
    description: os(10000),
    city: os(100),
    suburb: os(500),
    startDate: os(50),
    startTime: os(50),
    endTime: os(50),
    endDate: os(50),
    recurrence: os(50),
    recurUntil: os(50),
    placeName: os(1000),
    streetAddress: os(1000),
    showPrecise: z.boolean().nullish(),
    organiserName: os(1000),
    contactEmail: os(1024),
    websiteUrl: os(2000),
    isFree: z.boolean().nullish(),
    priceNote: os(1000),
    isPublic: z.boolean().nullish(),
    imageRights: z.boolean().nullish(),
    childrenInImage: z.boolean().nullish(),
    imageKidSafe: z.boolean().nullish(),
    imageUrl: os(2000),
    preset: os(100),
    startedAt: z.number().nullish(),
  })
  .strict()

/**
 * POST /api/local — guest Local listings. The field set is the Local submit
 * form's state plus imagePath/imageRights/startedAt added at send time;
 * lib/local parseLocal remains the business validator.
 */
export const localCreateBody = z
  .object({
    company: os(500),
    title: os(1000),
    category: os(100),
    description: os(10000),
    address: os(1000),
    suburb: os(500),
    postcode: os(20),
    city: os(100),
    startDate: os(50),
    endDate: os(50),
    startTime: os(50),
    endTime: os(50),
    recurrence: os(50),
    recurUntil: os(50),
    priceNote: os(1000),
    organiserName: os(1000),
    contactEmail: os(1024),
    websiteUrl: os(2000),
    isPublic: z.boolean().nullish(),
    imagePath: os(2000),
    imageRights: z.boolean().nullish(),
    startedAt: z.number().nullish(),
  })
  .strict()

// ---------------------------------------------------------------------------
// Beacons and evolving payloads (strip — strict is NOT safe here)
// ---------------------------------------------------------------------------

/**
 * POST /api/ai-search — strip, not strict: the Ask doors are several
 * first-party surfaces that have grown fields over time (hints, chips,
 * coordinates), and this public search door must keep answering when an
 * older cached client sends a superset. Unknown keys are dropped by the
 * parse, so nothing unlisted reaches the handler. `hints` is likewise
 * stripped to the four keys lib/search-hints reads.
 */
export const aiSearchBody = z.object({
  q: os(1000),
  city: os(100),
  hints: z
    .object({ when: os(200), budget: os(200), category: os(200), area: os(200) })
    .nullish(),
  maxPrice: z.union([z.number(), s(20)]).nullish(),
  subTag: os(200),
  lat: z.union([z.number(), s(50)]).nullish(),
  lng: z.union([z.number(), s(50)]).nullish(),
})

/** POST /api/analytics/search — beacon: strip (sendBeacon payloads evolve). */
export const analyticsSearchBody = z.object({ h: os(500) })

/** POST /api/events/[id]/click — beacon: strip; an empty body is a
 *  long-standing valid shape (older beacons send none) and is handled by
 *  the route before this schema is consulted. */
export const eventClickBody = z.object({ kind: os(50), surface: os(50) })

/** POST /api/events/[id]/signal — beacon: strip (clients add surfaces). */
export const eventSignalBody = z.object({ kind: os(50), surface: os(50) })

/** POST /api/venues/[id]/signal — beacon: strip. */
export const venueSignalBody = z.object({ kind: os(50) })

/** POST /api/landing/hit — beacon: strip (UTM fields evolve with campaigns). */
export const landingHitBody = z.object({
  path: os(2000),
  kind: os(50),
  referrer: os(2000),
  utmSource: os(500),
  utmMedium: os(500),
})

/** POST /api/reach — appearance beacon: strip. */
export const reachBody = z.object({
  surface: os(50),
  ids: idList(),
  spotlightIds: idList(),
  term: os(500),
})

/** POST /api/local-ads/itinerary — ids arrive as an array from the client
 *  or a comma-joined string from the GET form of this route; both shapes
 *  are long-standing (see idsFrom in the route). Strip: impression beacon. */
export const localAdsItineraryBody = z.object({
  ids: z.union([z.array(s(200)).max(200), s(5000)]).nullish(),
})

// ---------------------------------------------------------------------------
// Query strings and route params
//
// Query schemas are always strip: a URL in the wild legitimately carries
// parameters this app does not own (utm_*, shared-link extras, crawler
// additions), so strict would reject real traffic. Values arrive as
// strings by construction; the schemas pin the known key set and types,
// and the handlers keep their own allowlists/defaults for the values.
// ---------------------------------------------------------------------------

/** GET /api/search */
export const searchQuery = z.object({
  q: os(1000),
  city: os(100),
  when: os(100),
  budget: os(100),
  vibe: os(500),
  suburb: os(500),
  from: os(20),
})

/** GET /api/local */
export const localQuery = z.object({
  mine: os(10),
  city: os(100),
  category: os(2000),
  suburb: os(500),
  free: os(10),
  lgbti: os(10),
  q: os(1000),
  when: os(100),
  from: os(20),
  to: os(20),
})

/** GET /api/featured and GET /api/events/stats — a lone city hint. */
export const cityQuery = z.object({ city: os(100) })

/** GET /api/outings */
export const outingsQuery = z.object({ slug: os(200), city: os(100) })

/** GET /api/nl/img — e is the event id, k the image kind. */
export const nlImgQuery = z.object({ e: os(100), k: os(20) })

/** GET /api/local-ads/itinerary — comma-joined ids. */
export const localAdsIdsQuery = z.object({ ids: os(5000) })

/** A route [id] param: event/venue/listing ids and slug-form event params
 *  all reach a Prisma lookup. Non-empty, bounded, otherwise uninterpreted —
 *  existence and shape rules stay with the handlers that own them. */
export const idParam = z.object({ id: s(500).min(1) })

/** app/s/[code] — the route's own ^[a-z0-9]{6,12}$ rule stays in the route. */
export const codeParam = z.object({ code: s(64).min(1) })

/** app/sitemaps/events/[page] — the route's own 1–50 rule stays in the route. */
export const pageParam = z.object({ page: s(20).min(1) })

/** POST /api/local/extract — multipart form fields other than the file
 *  itself (the file's size/type rules stay in the route, which owns the
 *  bytes). Strip: form posts can carry browser-added fields. */
export const localExtractForm = z.object({ url: os(5000), city: os(100) })
