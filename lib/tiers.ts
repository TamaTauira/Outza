export type Tier = 'SILVER' | 'BRONZE' | 'GOLD'
export type Addon = 'SPOTLIGHT' | 'FRONTROW'
export type Duration = 7 | 14 | 30

export interface TierDef {
  key: Tier
  name: string
  priceCents: number
  days: number
  color: string
  tagline: string
  perks: string[]
  /** price in cents per campaign length */
  prices: Record<Duration, number>
  /** the campaign length each package is sold around */
  headlineDays: Duration
}

export const DURATIONS: { days: Duration; label: string; note?: string }[] = [
  { days: 7, label: '7 days', note: 'Launch week' },
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days', note: 'Best value' },
]

/** Promotion packages (one-time payment, AUD inc. GST, per event). Boost < Spotlight < Headliner.
 *  DB keys stay SILVER/BRONZE/GOLD so existing promotions keep working. */
export const TIERS: TierDef[] = [
  {
    key: 'SILVER', name: 'Boost', priceCents: 1900, days: 7, headlineDays: 7, color: '#C0C7D1', tagline: 'The easy first boost',
    perks: ['Highlighted event card with a “Boost” badge', 'Placed in the Featured band for your event’s city', 'Basic reporting: listing views and ticket opens'],
    prices: { 7: 1900, 14: 2900, 30: 4900 },
  },
  {
    key: 'BRONZE', name: 'Spotlight', priceCents: 4900, days: 14, headlineDays: 14, color: '#CD7F32', tagline: 'Homepage placement, pinned to your city',
    perks: ['Everything in Boost', 'Homepage placement, ranked above Boost', 'A bronze-ringed pin on your city’s map', 'See every ticket link that gets opened'],
    prices: { 7: 2900, 14: 4900, 30: 7900 },
  },
  {
    key: 'GOLD', name: 'Headliner', priceCents: 9900, days: 30, headlineDays: 30, color: '#F5B700', tagline: 'Top of your city’s Featured band',
    perks: ['Everything in Spotlight', 'Highest rank in the Featured band for your event’s city', 'A gold-ringed pin with a halo on your city’s map', 'Eligible for a Sponsored slot in subscriber digest emails, after Newsletter boosts — only when the event date falls inside the issue’s window'],
    prices: { 7: 4900, 14: 6900, 30: 9900 },
  },
]

export interface AddonDef { key: Addon; name: string; desc: string; prices: Record<Duration, number> }

/** Optional extras bought alongside a package; they run for the same campaign length. */
export const ADDONS: AddonDef[] = [
  { key: 'FRONTROW', name: 'Front-row placement', desc: 'First position in the Featured band, shown nationwide in every city.', prices: { 7: 2900, 14: 4900, 30: 7900 } },
  { key: 'SPOTLIGHT', name: 'Newsletter boost', desc: 'One of up to two Sponsored slots in the “From a promoter” section of a subscriber’s digest in your event’s city while your boost runs — placed ahead of Headliner events, clearly labelled Sponsored.', prices: { 7: 1900, 14: 2900, 30: 3900 } },
]

export const PRO_PLAN = {
  name: 'Promoter Pro',
  priceCents: 2900,
  days: 30,
  discountPct: 15,
  perks: ['15% off packages, add-ons and short boosts', 'Promoter Pro on your account', 'Views and ticket-link analytics on all your events'],
}

/** Monthly organiser plans live in ORGANISER_PLANS (lib/sponsorship) — the same
 *  list Pro & billing renders. There is no second plan list. */

/** Local recommendation shown beneath a single event, until that event ends. Flat price. */
export const LOCAL_AD = {
  name: 'Local recommendation',
  priceCents: 5900,
  desc: 'Restaurants, bars, parking and experience operators: appear as a “Recommended” pick beneath a specific event, until it ends.',
}

export const TIER_RANK: Record<Tier, number> = { SILVER: 1, BRONZE: 2, GOLD: 3 }
export const TIER_KEYS: Tier[] = ['SILVER', 'BRONZE', 'GOLD']
export const tierDef = (t: string) => TIERS.find((x) => x.key === t)
/**
 * The campaign lengths a tier's price ladder names after its headline
 * length: every length in DURATIONS except the headline, in DURATIONS
 * order. Derived from this config, never listed per page — a tier's
 * ladder then covers every price the config carries by construction.
 * (Audit v6 N1: /pricing kept its own per-tier alt list with Headliner
 * empty — its headline is the longest length, so a "longer lengths"
 * list named none of its other prices and the $69 / 14 days the builder
 * sells never reached the pricing page's summary rows.)
 */
export const tierAltDays = (t: TierDef): Duration[] => DURATIONS.map((d) => d.days).filter((d) => d !== t.headlineDays)
/**
 * The map popup's tier chip for a promotion key: a known tier shows
 * its display name in its tier colour class; anything else — the
 * short boosts (EVENING / DAY_PASS), which have no tier definition,
 * and any unrecognised key — reads "Sponsored" in the neutral Boost
 * silver, the same fallback the featured cards use for a sponsored
 * badge with no tier colour. An unrecognised key must never print
 * raw to the public (owner, 2026-12-02).
 */
export function popupTierChip(tier: string): { name: string; className: string } {
  const def = tierDef(tier)
  if (def) return { name: def.name, className: `se-${def.key.toLowerCase()}` }
  return { name: 'Sponsored', className: 'se-silver' }
}
export const addonDef = (a: string) => ADDONS.find((x) => x.key === a)
export const isTier = (t: unknown): t is Tier => t === 'SILVER' || t === 'BRONZE' || t === 'GOLD'
export const isAddon = (a: unknown): a is Addon => a === 'SPOTLIGHT' || a === 'FRONTROW'
export const isDuration = (d: unknown): d is Duration => d === 7 || d === 14 || d === 30
/**
 * Display name for a promotion product key, for rendered surfaces
 * (promoter dashboard, invoices, promotion emails, the admin list).
 * A known tier or add-on shows its canonical name; anything else —
 * the short boosts (EVENING / DAY_PASS), which have no product
 * definition here, and any unrecognised key — reads "Sponsored",
 * the same fallback popupTierChip applies on the public map popup.
 * An unrecognised key must never print raw (owner, 2026-12-02).
 */
export const productName = (key: string) => tierDef(key)?.name ?? addonDef(key)?.name ?? 'Sponsored'
export const formatAud = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`
/** Invoices always show cents, including whole-dollar amounts. */
export const formatAudCents = (cents: number) => `$${(cents / 100).toFixed(2)}`
export const applyPro = (cents: number, pro: boolean) => (pro ? Math.round(cents * (1 - PRO_PLAN.discountPct / 100)) : cents)

/** Price breakdown for a campaign. All amounts in cents. */
export function quote(tier: Tier, days: Duration, addons: Addon[], pro: boolean) {
  const lines = [
    { key: tier as string, name: `${tierDef(tier)!.name} package`, listCents: tierDef(tier)!.prices[days] },
    ...addons.map((a) => ({ key: a as string, name: addonDef(a)!.name, listCents: addonDef(a)!.prices[days] })),
  ].map((l) => ({ ...l, cents: applyPro(l.listCents, pro) }))
  const list = lines.reduce((s, l) => s + l.listCents, 0)
  const total = lines.reduce((s, l) => s + l.cents, 0)
  return { lines, list, total, saving: list - total }
}
