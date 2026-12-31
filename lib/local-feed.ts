/**
 * One neighbourhood feed. Local sales and community submissions share a section
 * and a date, and the same real-world listing is shown once.
 */
import { redactSchoolNames, schoolContentTreatment, stripStreetAddresses, suburbMatches } from '@/lib/community-shared'

export interface FeedItem {
  id: string
  title: string
  section: string
  suburb: string
  city: string
  date: string
  time: string | null
  endTime?: string | null
  isFree: boolean
  /** Set on community events (kind 'community') from the event's own flag; Local listings carry no such flag and leave it undefined. */
  isLGBTI?: boolean
  price: string | null
  href: string
  kind: 'local' | 'community'
  status?: string | null
  /** A permanent venue listing itself (its title is the venue's name and it runs on several dates), not a one-off event at a venue. Set by the feed route (R-64). */
  venue?: boolean
  /** Public pin. School listings never receive a street coordinate. */
  lat?: number | null
  lng?: number | null
  /** Short fact from the listing text. Never invented. */
  blurb?: string | null
  /** The listing's own picture. Empty when there isn't one; the page uses a genre holding image then. */
  imageUrl?: string | null
  /** Street address as stored — set for Local listings (kind 'local') only. */
  address?: string | null
  /** Venue name — set for community events (kind 'community') only, already redacted for public view. */
  venueName?: string | null
  /** Venue address — community events only, already redacted (null unless the organiser chose PRECISE). */
  venueAddress?: string | null
}

/** First real http(s) picture. Holding art is chosen by the page, not stored here. */
export function feedPhoto(urls: Array<string | null | undefined>): string | null {
  for (const url of urls) {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return url
  }
  return null
}

/** A card line from the listing's own words. Too-short blurbs stay off the card. */
export function feedBlurb(text: string | null | undefined): string | null {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length < 12) return null
  if (clean.length <= 160) return clean
  const cut = clean.slice(0, 157).replace(/\s+\S*$/, '').trim()
  return `${cut || clean.slice(0, 157).trim()}…`
}

const norm = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '')

export function feedKey(item: Pick<FeedItem, 'city' | 'suburb' | 'title' | 'date'>): string {
  return `${norm(item.city)}|${norm(item.suburb)}|${norm(item.title)}|${item.date}`
}

/** Community rows win when a sale was also imported into VibePeep Local. */
export function dedupeFeed(items: FeedItem[]): FeedItem[] {
  const ranked = [...items].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'community' ? -1 : 1))
  const seen = new Set<string>()
  const out: FeedItem[] = []
  for (const item of ranked) {
    const key = feedKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title))
}

const DRIVEWAY_SALE = /\b(garage|yard|moving|car[- ]?boot|boot)\s+sales?\b/i
const SWAP_MEET = /\bswap\s*meets?\b/i

/**
 * Title-led patterns for the 2026-12 sections. These read the title only, so a
 * passing mention in a description cannot pull a listing out of the shelf its
 * title earns. Precedence among the new claims (and against the older rules)
 * is stated once, at the claim site in sectionForText.
 */
const TRIVIA_NIGHT = /\b(trivia|quiz|bingo|board\s?games?|games?\s+night|mahjong)\b/i
const DOG_NAMED = /\b(dog|puppy|pup)\b/i
const KIDS_FAMILY = /\b(kids?|children|toddlers?|playgroup|teddy\s+bears?\s+picnic|family\s+(?:fun|day))\b/i
const WORKSHOP_CLASS = /\b(workshops?|masterclass|classes|class|lessons?)\b/i
const FAIR_DAY = /\b(fairs?|festivals?)\b/i
const POPUP_TITLE = /\b(pop-?ups?|popup)\b/i

/**
 * Guards against the keywords doing double duty: "fair" as an adjective or
 * proper noun (Fair Trade, Fair Work, FAIR's Access), a Children's Hospital
 * fundraiser (a gala for a hospital is not a kids' activity), and "class" /
 * "lessons" as quality or liturgy (World Class, Lessons and Carols, Class
 * Act). The guards only veto the WEAK triggers (children, class/lessons,
 * fair): a strong trigger in the same title (playgroup, workshop, festival)
 * still claims its section. Apostrophes are matched curly and straight —
 * production titles carry U+2019.
 */
const FAIR_COMPOUND = /\bfair['’ʼ`]s\b|\bfair[\s\-–—]+(?:trade|work|access|energy)\b/i
const KIDS_EXCLUSION = /\bchildren['’ʼ`]?s[\s-]+(?:hospitals?|medical|research|health)\b/i
const WORKSHOP_COMPOUND = /\b(?:lessons?[\s-]*(?:and|&|\+)[\s-]*carols|world[\s-]class|first[\s-]class|class[\s-]act|class[\s-]+of[\s-]+['’]?\d{2,4}|business[\s-]class|working[\s-]class)\b/i
const KIDS_STRONG = /\b(kids?|toddlers?|playgroup|teddy\s+bears?\s+picnic|family\s+(?:fun|day))\b/i
const WORKSHOP_STRONG = /\b(workshops?|masterclass)\b/i
const FESTIVAL_DAY = /\bfestivals?\b/i

/** A swap or neighbourhood gathering. A driveway sale, a market, or a swap meet is not one. */
export function isCommunityGathering(text: string): boolean {
  if (DRIVEWAY_SALE.test(text) || SWAP_MEET.test(text) || /\bmarkets?\b/i.test(text)) return false
  return /\bswaps?\b/i.test(text)
    || /\b(community (?:event|gathering|morning|afternoon|meetup)|street party|working bee)\b/i.test(text)
}

export function sectionForText(title: string, description?: string | null, category?: string | null): string {
  const text = `${title} ${description ?? ''}`
  if (DRIVEWAY_SALE.test(text)) return 'garage-sales'
  if (isCommunityGathering(text)) return 'community-events'
  // Swap meets file as markets on their title, like every other markets
  // claim: a swap meet mentioned only in the description is prose, and
  // prose cannot file the shelf.
  if (SWAP_MEET.test(title) || (/\bswaps?\b/i.test(title) && /\bmarkets?\b/i.test(title))) return 'farmers-markets'
  if (category === 'GARAGE') return 'garage-sales'
  if (category === 'WAREHOUSE') return 'warehouse-sales'
  if (category === 'MARKET') return 'farmers-markets'
  if (/\b(garage|car-?boot)\b/i.test(text)) return 'garage-sales'
  if (/\b(warehouse|clearance)\b/i.test(text) || /\bsample\s+sales?\b/i.test(text)) return 'warehouse-sales'
  // A school-holiday program is a family activity, not a school fundraiser:
  // claim it before the bare "school" keyword below files it as a fete.
  if (/\bschool[- ]holidays?\b/i.test(title)) return 'kids-family'
  // Filing is title/site-led (RED #790 Low): a beneficiary
  // mention in prose does not file a pub trivia night as a
  // school fete; treatment (pin/address) still judges prose.
  if (schoolContentTreatment({ title }) || schoolContentTreatment({ title: '', description, venueName: 'venue' })) return 'school-fundraisers'
  if (/\b(markets?|farmers)\b/i.test(title)) return 'farmers-markets'
  // The 2026-12 sections claim by title, in this order, before the broader
  // text rules below: a school-run night has already been claimed by the
  // school rule above, so what reaches here is open. Format beats cause and
  // host for trivia (a trivia fundraiser, or a sports club's trivia night,
  // files here, not under Charity or Sport); a dog event named in the title
  // stays dog-friendly even when it is part of a fair; kids named in the
  // title beat the workshop they are doing; the activity beats the venue
  // for workshops (a workshop held at a fair files here, not under Fairs);
  // and a titled fair files as a fair even when its theme is art. The
  // compound guards keep adjective/proper-noun uses of the keywords out.
  if (TRIVIA_NIGHT.test(title)) return 'trivia-games'
  if (DOG_NAMED.test(title)) return 'dog-friendly'
  if (KIDS_STRONG.test(title) || (KIDS_FAMILY.test(title) && !KIDS_EXCLUSION.test(title))) return 'kids-family'
  if (WORKSHOP_STRONG.test(title) || (WORKSHOP_CLASS.test(title) && !WORKSHOP_COMPOUND.test(title))) return 'workshops-classes'
  if (FESTIVAL_DAY.test(title) || (FAIR_DAY.test(title) && !FAIR_COMPOUND.test(title))) return 'fairs-festivals'
  // Pop-ups claim by title too, last in the title block: the format claims
  // above (a workshop, a dog event, a trivia night) beat the pop-up venue,
  // just as the activity beats the venue for workshops. A pop-up mention in
  // description prose never claims the shelf — a permanent venue whose
  // blurb mentions its seasonal pop-ups is not a pop-up (The Grounds of
  // Alexandria filed here on prose alone until 2026-12). "Stall" is not a
  // pop-up signal at all: a stall is a market fixture.
  if (POPUP_TITLE.test(title)) return 'neighbourhood-popups'
  if (/\b(dog|puppy|pup)\b/i.test(text)) return 'dog-friendly'
  // Markets are title-led as well (the claims above): a market mentioned
  // only in the description does not file the shelf. What reaches here has
  // no market in its title and no stored MARKET bucket, so prose alone
  // leaves it to the remaining readings and its stored category.
  if (/\b(run(?:ning)? club|park ?runs?|athletics|sport|football|netball|cricket|soccer|footy|tennis)\b/i.test(text)) return 'community-sport'
  if (/\b(bird(?:ing|s|watch(?:ing)?)?|nature group|bushwalk|wildlife|conservation)\b/i.test(text)) return 'community-events'
  if (/\b(charity|fundraiser|donate|appeal)\b/i.test(text)) return 'charity-events'
  if (/\b(art|exhibition|gallery|studio)\b/i.test(text)) return 'local-art'
  if (category === 'COMMUNITY') return 'community-events'
  return 'community-events'
}

export function sectionForLocal(listing: { category: string; title: string; description?: string | null }): string {
  return sectionForText(listing.title, listing.description, listing.category)
}


/**
 * School treatment by content, not section/title only (RED #788
 * H2, broadened RED #789 H-B): suburb-only treatment — centroid
 * pin, no street address, no postcode/organiser/website, street
 * and school-name text stripped from copy, no picture unless
 * kid-safe — for a listing sited at an institution by content.
 */
export function localSchoolTreatment(input: {
  section?: string | null
  title?: string | null
  description?: string | null
  venueName?: string | null
  address?: string | null
  organiserName?: string | null
}): boolean {
  // One predicate, shared with redactCommunityPublic (RED #789
  // H-B): Primary/College/Academy/preschool/kindergarten/PS
  // content, site-vs-mention, old-school/fundraiser-at-a-pub
  // balance — lib/community-shared schoolContentTreatment.
  return schoolContentTreatment(input)
}

/** Strip a school-sited Local listing to its public shape. */
export function stripLocalSchoolFields<T extends {
  title?: string | null
  address?: string | null
  postcode?: string | null
  organiserName?: string | null
  websiteUrl?: string | null
  description?: string | null
  imageUrl?: string | null
  priceNote?: string | null
  sourceName?: string | null
  lat?: number | null
  lng?: number | null
}>(row: T): T {
  return {
    ...row,
    ...('title' in row && typeof row.title === 'string' ? { title: redactSchoolNames(stripStreetAddresses(row.title)) } : {}),
    address: null,
    postcode: null,
    organiserName: null,
    websiteUrl: null,
    ...('sourceName' in row ? { sourceName: null } : {}),
    ...('lat' in row ? { lat: null } : {}),
    ...('lng' in row ? { lng: null } : {}),
    ...(typeof row.priceNote === 'string' ? { priceNote: redactSchoolNames(stripStreetAddresses(row.priceNote)) } : {}),
    // Kid-safe image gate (RED #789 H-B): a Local listing carries
    // no kid-safe attestation, so a content-school picture is
    // withheld whole, asset variants included by the caller.
    ...('imageUrl' in row ? { imageUrl: null } : {}),
    description: typeof row.description === 'string' ? redactSchoolNames(stripStreetAddresses(row.description)) : row.description,
  }
}

/** A stored Pop-up (or a generic community tag) loses to a clearer reading of the title. A deliberate other tag stays. */
export function refineStoredSection(stored: string | null | undefined, title: string, description?: string | null, venueName?: string | null, address?: string | null): string {
  const text = `${title} ${description ?? ''}`
  // School wins over every stored shelf (RED #788 H2): content
  // that sites a listing at a school files it on the school
  // shelf however it was stored, so section-driven treatment
  // downstream can never be dodged by a stale tag. The one
  // exception is the school-holiday season with no school site
  // named, which stays kids-family (localSchoolTreatment still
  // judges the site text separately for pin/address).
  if (localSchoolTreatment({ section: stored, title, description, venueName, address })
    && !(/\bschool[- ]holidays?\b/i.test(title) && !localSchoolTreatment({ title: '', description, venueName, address }))) {
    return 'school-fundraisers'
  }
  if (isCommunityGathering(text)) return 'community-events'
  const guessed = sectionForText(title, description)
  // A stored Pop-ups tag is always re-derived rather than trusted: the
  // shelf is title-led (2026-12, Option C), so a pop-up tag the title
  // does not earn — an import artefact, or a community submission whose
  // title names something else — gives way to the title's reading. Other
  // stored sections are trusted unless a rule below says otherwise; the
  // asymmetry is deliberate, because Pop-ups was the prose-driven shelf.
  if (!stored || stored === 'neighbourhood-popups') return guessed
  if (stored === 'community-events' && guessed !== 'community-events') return guessed
  if (stored === 'garage-sales' && guessed !== 'garage-sales' && !/\b(garage|yard|moving|car[- ]?boot|boot)\s+sales?\b/i.test(text)) return guessed
  return stored
}

export function filterFeed(items: FeedItem[], opts: { section?: string; sections?: string[]; suburb?: string; isFree?: boolean; isLGBTI?: boolean }): FeedItem[] {
  // A multi-pick of types is a union, exactly as the board's category
  // multi-select behaves: an item survives when its section is any one
  // of the picked sections. `section` (the single-pick form) is the
  // one-element case of the same rule.
  const sections = opts.sections?.length ? opts.sections : opts.section ? [opts.section] : []
  return items.filter((item) => {
    if (sections.length && !sections.includes(item.section)) return false
    if (opts.suburb && !suburbMatches(item.suburb, opts.suburb)) return false
    if (opts.isFree && !item.isFree) return false
    if (opts.isLGBTI && item.isLGBTI !== true) return false
    return true
  })
}

const inAustralia = (lat: number, lng: number) => lat > -45 && lat < -9 && lng > 112 && lng < 155

function usablePin(pin: { lat?: number | null; lng?: number | null } | null): { lat: number; lng: number } | null {
  if (!pin || pin.lat == null || pin.lng == null) return null
  const lat = Number(pin.lat)
  const lng = Number(pin.lng)
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !inAustralia(lat, lng)) return null
  return { lat, lng }
}

/**
 * Pin shown on the Local map. A school fundraiser stays on the suburb centroid
 * even when a street geocode exists. Anything else prefers the stored pin.
 */
export function chooseFeedPin(
  section: string,
  stored: { lat?: number | null; lng?: number | null } | null,
  suburb: { lat?: number | null; lng?: number | null } | null,
  text?: string | null,
): { lat: number; lng: number } | null {
  if (section === 'school-fundraisers') return usablePin(suburb)
  // A listing sited at a named school in any section (e.g. a
  // kids-family school-holiday program) keeps the school
  // treatment: suburb centroid, never a precise pin.
  if (localSchoolTreatment({ section, title: text })) return usablePin(suburb)
  // Legacy pin rule: a kids-family listing naming a school in
  // its text keeps the suburb pin even when the words are
  // "school holiday" — the precise pin is the risk, and the
  // safe side costs only precision.
  if (section === 'kids-family' && /\bschool\b/i.test(text ?? '')) return usablePin(suburb)
  return usablePin(stored) ?? usablePin(suburb)
}

export function sectionCounts(items: FeedItem[]): Record<string, number> {
  const seen = new Set<string>()
  const counts: Record<string, number> = {}
  for (const item of items) {
    const id = `${item.kind}|${item.id}`
    if (seen.has(id)) continue
    seen.add(id)
    counts[item.section] = (counts[item.section] ?? 0) + 1
  }
  return counts
}
