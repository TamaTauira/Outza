import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { MOST_SAVED_MIN_SAVES, audienceProofLine, campaignRunning, heldCampaign, liveCampaign, overviewCampaignStats, overviewStatsAllZero, visibleTopSaved, weeklyTrendPct } from './promoter-rules'

test('the Most saved callout renders only at 25 saves or more', () => {
  assert.equal(MOST_SAVED_MIN_SAVES, 25)
  const top = { title: 'Big Night', venue: 'The Hall', saves: 24 }
  // Below the threshold the segment must not render at all.
  assert.equal(visibleTopSaved(top), null)
  assert.equal(visibleTopSaved({ ...top, saves: 0 }), null)
  // At and above it, the event passes through untouched.
  assert.equal(visibleTopSaved({ ...top, saves: 25 })?.saves, 25)
  assert.equal(visibleTopSaved({ ...top, saves: 431 })?.title, 'Big Night')
  assert.equal(visibleTopSaved(null), null)
  assert.equal(visibleTopSaved(undefined), null)
})

test('the Overview stats wall hides only while all five stats are zero', () => {
  const zero = { live: 0, held: 0, views: 0, clicks: 0, fans: 0, spend: 0, heldSpend: 0 }
  assert.equal(overviewStatsAllZero(zero), true)
  for (const key of ['live', 'held', 'views', 'clicks', 'fans', 'spend', 'heldSpend'] as const) {
    assert.equal(overviewStatsAllZero({ ...zero, [key]: 1 }), false, `${key} alone brings the wall back`)
  }
})

test('the rules are wired into the surfaces they govern', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  // The snapshot and the Hero both gate the callout through the helper.
  assert.ok(read('../app/promoters/supply.ts').includes('visibleTopSaved(topSaved)'))
  assert.ok(read('../app/promoters/marketing.tsx').includes('visibleTopSaved(supply?.audience?.topSaved)'))
  const client = read('../app/promoter/promoter-client.tsx')
  // The Overview stats wall is gated on the all-zero rule: all five KPIs sit
  // inside the {!allZero && (…)} block, ahead of "How it works".
  assert.ok(client.includes('overviewStatsAllZero(stats)'))
  const gate = client.indexOf('{!allZero && (')
  assert.ok(gate >= 0, 'the KPI grid is wrapped in the all-zero gate')
  const gated = client.slice(gate, client.indexOf('How it works', gate))
  for (const label of ['Live campaigns', 'Listing views', 'Ticket clicks', 'Saves and going', 'Total invested']) {
    assert.ok(gated.includes(label), `${label} KPI sits inside the all-zero gate`)
  }
  // The getting-started card leads the Overview — ahead of the stats wall —
  // with its copy verbatim.
  const cardAt = client.indexOf('Nothing on your board yet')
  assert.ok(cardAt >= 0 && cardAt < gate, 'the getting-started card renders ahead of the stats wall')
  assert.ok(client.includes('Create an event you can edit, claim one you organise, or add a local business ad. Views and ticket taps show up here once people open your listings.'))
  // The test-mode banner is gone from the dashboard — neither the copy
  // constant nor its literal text — and the settled payments line appears
  // on Pro & billing only, in place of the banner's slot.
  assert.ok(!client.includes('PAYMENTS_COPY.testBanner'))
  assert.ok(!client.includes('Test mode: Boost, Spotlight, Headliner'))
  assert.ok(client.includes("tab === 'billing' && <p className=\"mt-5 text-sm text-muted-foreground\">{PAYMENTS_LINE}</p>"))
})

test('the audience trend needs a real base week', () => {
  assert.equal(weeklyTrendPct(112, 100), 12)
  assert.equal(weeklyTrendPct(88, 100), -12)
  assert.equal(weeklyTrendPct(100, 100), 0)
  // No base, no trend — never a made-up one.
  assert.equal(weeklyTrendPct(50, 0), null)
  assert.equal(weeklyTrendPct(50, -3), null)
})

test('the audience proof line is built only from recorded counts', () => {
  assert.equal(audienceProofLine(null), null)
  assert.equal(audienceProofLine(undefined), null)
  assert.equal(
    audienceProofLine({ browsers: 3231, saves: 412, browsersPrevWeek: 3000, savesPrevWeek: 368, savedEvents: 103 }),
    '3,231 people browsing this week · 412 events saved this week · an average of 4 saves per saved event · saves up 12% on the week before',
  )
  // No saved events and no base week: the two raw counts stand alone.
  assert.equal(
    audienceProofLine({ browsers: 10, saves: 0, browsersPrevWeek: 0, savesPrevWeek: 0, savedEvents: 0 }),
    '10 people browsing this week · 0 events saved this week',
  )
  // A flat week adds no trend clause.
  assert.equal(
    audienceProofLine({ browsers: 10, saves: 5, browsersPrevWeek: 9, savesPrevWeek: 5, savedEvents: 5 }),
    '10 people browsing this week · 5 events saved this week · an average of 1 save per saved event',
  )
  // Singular counts read singular, in every clause.
  assert.equal(
    audienceProofLine({ browsers: 1, saves: 1, browsersPrevWeek: 0, savesPrevWeek: 0, savedEvents: 1 }),
    '1 person browsing this week · 1 event saved this week · an average of 1 save per saved event',
  )
})

test('the audience line is wired into both sales surfaces from the one snapshot', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  assert.ok(read('../app/promoters/marketing.tsx').includes('audienceProofLine(supply?.audience)'))
  assert.ok(read('../app/pricing/page.tsx').includes('audienceProofLine((await supplySnapshot())?.audience)'))
  assert.ok(read('../app/promoters/supply.ts').includes('savesPrevWeek'))
  assert.ok(read('../app/promoters/supply.ts').includes('savedEvents: savedGroups.length'))
})

// Ruthless Audit v6 H1: the Overview aggregates must not present a
// test-mode (uncharged, unpublished) campaign as live or as money
// invested. The split lives in overviewCampaignStats so the semantics are
// pinned here, not just in the component's arithmetic.
test('a running test-mode campaign is held, never live; a paid one is live', () => {
  const now = new Date('2026-12-04T00:00:00Z')
  const future = '2026-12-18T00:00:00Z'
  const held = { status: 'ACTIVE', amountCents: 4900, paymentMode: 'test', endsAt: future }
  const paid = { status: 'ACTIVE', amountCents: 4900, paymentMode: 'card', endsAt: future }
  assert.equal(campaignRunning(held, now), true)
  assert.equal(heldCampaign(held, now), true)
  assert.equal(liveCampaign(held, now), false)
  assert.equal(heldCampaign(paid, now), false)
  assert.equal(liveCampaign(paid, now), true)
  // An expired or non-active campaign is neither, whatever its mode.
  assert.equal(heldCampaign({ ...held, endsAt: '2026-12-01T00:00:00Z' }, now), false)
  assert.equal(liveCampaign({ ...paid, status: 'EXPIRED' }, now), false)
})

test('overview campaign stats count held campaigns separately and exclude uncharged value from spend', () => {
  const now = new Date('2026-12-04T00:00:00Z')
  const future = '2026-12-18T00:00:00Z'
  const tiers = ['SILVER', 'BRONZE', 'GOLD']
  const promos = [
    { id: 'held-tier', tier: 'BRONZE', status: 'ACTIVE', amountCents: 4900, paymentMode: 'test', endsAt: future },
    { id: 'live-tier', tier: 'BRONZE', status: 'ACTIVE', amountCents: 4900, paymentMode: 'card', endsAt: future },
    { id: 'held-addon', tier: 'FRONTROW', status: 'ACTIVE', amountCents: 1900, paymentMode: 'test', endsAt: future },
    { id: 'expired-paid', tier: 'SILVER', status: 'EXPIRED', amountCents: 1900, paymentMode: 'card', endsAt: '2026-11-01T00:00:00Z' },
    { id: 'expired-test', tier: 'SILVER', status: 'EXPIRED', amountCents: 2900, paymentMode: 'test', endsAt: '2026-11-01T00:00:00Z' },
  ]
  const passes = [
    { status: 'ACTIVE', amountCents: 3900, paymentMode: 'test', endsAt: future },
    { status: 'CANCELLED', amountCents: 3900, paymentMode: 'card', endsAt: future },
  ]
  const ads = [{ status: 'ACTIVE', amountCents: 5900, paymentMode: 'card', endsAt: future }]
  const stats = overviewCampaignStats(promos, passes, ads, tiers, now)
  // Only the paid running tier campaign is live; the test-mode tier
  // campaign is held (add-ons never counted as campaigns either way).
  assert.equal(stats.live, 1)
  assert.equal(stats.held, 1)
  // Invested = charged only: live tier 4900 + expired paid 1900 +
  // cancelled paid pass 3900 + paid ad 5900.
  assert.equal(stats.spend, 4900 + 1900 + 3900 + 5900)
  // The uncharged face value is reported separately, never as spend —
  // and it is the held set's own sum only (Ruthless Audit v8 H1): the
  // held add-on, the expired test campaign and the test pass are not
  // campaigns sitting in the dashboard, so none of them is in the line.
  assert.equal(stats.heldSpend, 4900)
})

test('held dollars equal the held-set sum, to the cent (Ruthless Audit v8 H1)', () => {
  const now = new Date('2026-12-04T00:00:00Z')
  const future = '2026-12-18T00:00:00Z'
  const tiers = ['SILVER', 'BRONZE', 'GOLD']
  // The audit's fixture shape: 7x Spotlight $49 + 1x Boost $29, all
  // ACTIVE test-mode, plus the account's other billing rows.
  const promos = [
    ...Array.from({ length: 7 }, (_, i) => ({ id: `spot-${i}`, tier: 'BRONZE', status: 'ACTIVE', amountCents: 4900, paymentMode: 'test', endsAt: future })),
    { id: 'boost-1', tier: 'SILVER', status: 'ACTIVE', amountCents: 2900, paymentMode: 'test', endsAt: future },
    // Attack rows: none of these is a campaign sitting in the dashboard.
    { id: 'cancelled-tier', tier: 'BRONZE', status: 'CANCELLED', amountCents: 4900, paymentMode: 'test', endsAt: future },
    { id: 'expired-tier', tier: 'GOLD', status: 'EXPIRED', amountCents: 9900, paymentMode: 'test', endsAt: '2026-11-01T00:00:00Z' },
    { id: 'pending-tier', tier: 'BRONZE', status: 'PENDING', amountCents: 4900, paymentMode: 'test', endsAt: future },
    { id: 'held-addon', tier: 'FRONTROW', status: 'ACTIVE', amountCents: 1900, paymentMode: 'test', endsAt: future },
    // A duplicate payload row for a held campaign changes neither the
    // count nor the dollars: both read the same deduped set.
    { id: 'spot-0', tier: 'BRONZE', status: 'ACTIVE', amountCents: 4900, paymentMode: 'test', endsAt: future },
  ]
  const passes = [{ status: 'ACTIVE', amountCents: 2900, paymentMode: 'test', endsAt: future }]
  const ads = [
    // The H1 item itself: a CANCELLED test local recommendation.
    { status: 'CANCELLED', amountCents: 5900, paymentMode: 'test', endsAt: future },
    // Even a live held recommendation is not a campaign.
    { status: 'ACTIVE', amountCents: 5900, paymentMode: 'test', endsAt: future },
  ]
  const stats = overviewCampaignStats(promos, passes, ads, tiers, now)
  assert.equal(stats.held, 8)
  assert.equal(stats.heldSpend, 7 * 4900 + 2900)
  assert.equal(stats.live, 0)
  assert.equal(stats.spend, 0)
  // Zero-held state: no held rows, no held dollars (the KPI line falls
  // back to its no-further-amount wording off this zero).
  const paidOnly = overviewCampaignStats(
    [{ id: 'live-1', tier: 'BRONZE', status: 'ACTIVE', amountCents: 4900, paymentMode: 'card', endsAt: future }],
    [],
    [],
    tiers,
    now,
  )
  assert.equal(paidOnly.held, 0)
  assert.equal(paidOnly.heldSpend, 0)
})

test('the H1 payment truth is wired into every persistent campaign presentation', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const client = read('../app/promoter/promoter-client.tsx')
  // Overview aggregates come from the pinned helper, not inline arithmetic.
  assert.ok(client.includes('overviewCampaignStats(all, passes, ads, TIER_KEYS)'), 'Overview stats derive from overviewCampaignStats')
  assert.ok(client.includes('label="In your dashboard"'), 'Overview carries the held-campaigns KPI')
  assert.ok(client.includes('window="Not public yet"'), 'the held KPI is labelled not public yet')
  assert.ok(client.includes('definition="Paid campaigns still active'), 'Live campaigns counts paid campaigns only, and says so')
  // Events status cell + Overview next-events both qualify a test-mode
  // campaign with the (b) label from PR #641's copy family.
  assert.ok((client.match(/In your dashboard — not public yet/g) ?? []).length >= 2, 'Events cell and next-events both carry the not-public-yet label')
  // The qualifier survives a coexisting paid tier (red Finding 3): both
  // surfaces check every running campaign on the event for a held one,
  // not only the campaign the badge happens to show.
  assert.ok(client.includes('const anyHeld ='), 'the Events cell checks every running campaign for a held one, not just the badge tier')
  assert.ok(client.includes('const heldTier ='), 'next-events checks every running tier campaign for a held one, not just the first found')
  const builder = read('../app/promoter/campaign-builder.tsx')
  assert.ok(builder.includes("p.tier === tier && p.status === 'ACTIVE'"), 'the builder looks up an active campaign of the chosen tier on the selected event')
  assert.ok(builder.includes('Already on'), 'the builder names the already-active campaign')
  assert.ok(builder.includes('not public yet'), 'the builder marks a held campaign as not public yet')
  // The already-active note is branch-true: a paid prior really is
  // extended — activatePromotion's stacking lookup finds paid actives —
  // but a held prior can no longer be duplicated at all: the checkout
  // route refuses a second activation of a product already held for the
  // event, and activation itself cancels a raced duplicate (the wiring
  // pins below). The note must state that refusal; "Review extension" is
  // offered for paid priors only.
  assert.ok(builder.includes("Activating again won't add a second"), 'the held branch says activating again adds no second campaign')
  assert.ok(builder.includes('this one is already waiting in your dashboard'), 'the held branch says the held campaign is already waiting in the dashboard')
  assert.ok(builder.includes("a second one can't be added while it is"), 'the held branch states the duplicate block')
  assert.ok(!builder.includes('Activating again would start a second'), 'the held branch no longer claims a second campaign starts — duplicates are refused')
  assert.ok(!builder.includes('campaign now, overlapping this one'), 'the held branch no longer describes an overlapping duplicate')
  assert.ok(!builder.includes('it would not extend it'), 'the held branch no longer uses the old extension-denial wording')
  assert.ok(!builder.includes('campaign for the same dates'), 'the held branch does not claim a second campaign runs for the same dates')
  assert.ok(!builder.includes('it would not extend this one'), 'the held branch does not use the pre-R2-1 extension-denial wording')
  assert.ok(builder.includes('Confirming again extends it from that date instead of overlapping it'), 'the paid branch keeps the (true) extension claim')
  assert.ok(builder.includes("existing.paymentMode !== 'test' ? 'Review extension' : 'Review campaign'"), 'only a paid prior is offered as an extension; a held prior gets the standard review wording')
  const boosts = read('../app/promoter/boost-studio.tsx')
  assert.ok(boosts.includes("row.paymentMode === 'test'"), 'boost rows check the payment mode')
  assert.ok(boosts.includes('In your dashboard — not public yet'), 'boost rows label held boosts as not public yet')
  const reachLoad = read('../lib/organiser-reach-load.ts')
  assert.ok(reachLoad.includes("spendCents: test ? null : row.amountCents"), 'Results rows carry no spend for a test-mode run')
  const reach = read('../components/reach-dashboard.tsx')
  assert.ok(reach.includes('row.test'), 'the Results table reads the test flag')
  assert.ok(reach.includes('In your dashboard — not public yet'), 'the Results table labels held runs as not public yet')
  // The section heading must be true for held rows too (red Finding 4).
  assert.ok(reach.includes('Spotlight and other campaign runs'), 'the Results heading covers held and paid runs alike')
  assert.ok(!reach.includes('Spotlight and other paid runs'), 'the Results heading no longer class-labels held rows as paid runs')
})

// Duplicate-activation block: a second activation of a product already
// held (test mode, ACTIVE, time left) for the same promoter + event must
// never mint an overlapping duplicate. The route refuses up front; the
// activation path serialises per event + product and cancels a raced
// duplicate. Paid duplicates keep their extension semantics.
test('the duplicate-activation block is wired into checkout and activation', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const route = read('../app/api/promotions/checkout/route.ts')
  // The route pre-check is gated on test mode and runs per quote line key
  // (add-ons included), refusing before any row is created.
  assert.ok(route.includes("paymentMode === 'test'"), 'the checkout route gates the duplicate pre-check on test mode')
  assert.ok(route.includes('tier: line.key'), 'the pre-check runs per quote line key')
  assert.ok(route.includes("status: 'ACTIVE', paymentMode: 'test'"), 'the pre-check looks up ACTIVE test-mode promotions per line key')
  assert.ok(route.includes('campaign is already in your dashboard for this event'), 'the tier refusal states the held truth')
  assert.ok(route.includes('add-on is already in your dashboard for this event'), 'the add-on refusal states the held truth')
  assert.ok(route.includes('It has not been added again.'), 'the refusal states nothing was added again')
  assert.ok(route.includes('duplicates.includes(tier)'), 'the route maps a raced duplicate-blocked tier line to the same refusal')
  const promotions = read('./promotions.ts')
  // Activation serialises per event + product on a Postgres advisory lock…
  assert.ok(promotions.includes('pg_advisory_xact_lock'), 'activation takes the advisory lock inside the transaction')
  assert.ok(promotions.includes('hashtext('), 'the lock key is hashed from the event + product key')
  // …and a test-mode duplicate inside the lock is cancelled, not activated.
  assert.ok(promotions.includes("promo.paymentMode === 'test'"), 'activation dedupes test-mode promotions inside the lock')
  assert.ok(promotions.includes("data: { status: 'CANCELLED' }"), 'a duplicate-blocked promotion is cancelled')
  assert.ok(promotions.includes('duplicate: true'), 'activation reports the duplicate block on its result')
  assert.ok(promotions.includes('duplicates.push(r.tier)'), 'activateOrder collects the duplicate-blocked product keys for its callers')
  const email = read('./promotion-email.ts')
  // A raced add-on-only duplicate leaves the tier standing and the add-on
  // row CANCELLED; the owner purchase email merges the order's lines, so
  // it must exclude CANCELLED rows from both its items list and its total
  // (red F1) — the email only ever describes promotions that stand.
  assert.ok(email.includes("status: { not: 'CANCELLED' }"), 'the owner purchase email excludes cancelled promotions from its lines and total')
  // The same raced order also reaches the promoter's billing history and
  // tax invoice (red F5): both merges must exclude a CANCELLED line from
  // the description/items and the amount/total when the order has standing
  // lines, while a fully-cancelled order keeps its Cancelled presentation.
  const client = read('../app/promoter/promoter-client.tsx')
  assert.ok(client.includes("p.status !== 'PENDING' && p.status !== 'CANCELLED'"), 'billing history counts an order as standing only from its non-cancelled lines')
  assert.ok(client.includes("p.status === 'CANCELLED' && standing.has(key)"), 'billing history excludes cancelled lines from an order with standing lines')
  const invoice = read('../app/promoter/invoice/[id]/page.tsx')
  assert.ok(invoice.includes("promos.some((p) => p.status !== 'CANCELLED') ? promos.filter((p) => p.status !== 'CANCELLED') : promos"), 'the tax invoice excludes cancelled lines when the order has standing lines, keeping a fully-cancelled order intact')
})

// Ruthless Audit v9 H1: on the fresh-activation path the duplicate
// block's refusal arrived wearing the recency guard's "just purchased"
// message — the recency guard ran first, and a fresh campaign's repeat
// attempts land inside its 90-second window. Whenever an ACTIVE held
// campaign exists for the promoter + event + product, the block's
// truthful tier message must be the refusal, inside the window and
// beyond it; the recency guard keeps the genuine same-checkout
// double-submit (PENDING rows from a checkout still in flight, where
// no ACTIVE campaign exists yet).
test('the duplicate block outranks the recency guard whenever a held campaign exists (Ruthless Audit v9 H1)', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const route = read('../app/api/promotions/checkout/route.ts')
  const blockAt = route.indexOf('Duplicate block (test mode only)')
  const tierMessageAt = route.indexOf('campaign is already in your dashboard for this event')
  const recencyAt = route.indexOf('That campaign was just purchased. Refresh before buying it again.')
  assert.ok(blockAt >= 0, 'the duplicate block is present in the checkout route')
  assert.ok(tierMessageAt >= 0, 'the truthful tier refusal is present in the checkout route')
  assert.ok(recencyAt >= 0, 'the recency guard refusal is still present')
  // Inside the window: a fresh held campaign matches both guards, so
  // the block must be evaluated first — its message is the one a repeat
  // attempt inside 90 seconds of activation returns.
  assert.ok(blockAt < recencyAt, 'the duplicate block runs before the recency guard')
  assert.ok(tierMessageAt < recencyAt, 'the first tier refusal in the route precedes the recency refusal, so it is the one returned for a held campaign')
  // Beyond the window: the block's own lookup carries no recency
  // condition, so the same truthful refusal fires at any attempt age.
  const heldAt = route.indexOf('const held = await prisma.promotion.findFirst', blockAt)
  assert.ok(heldAt >= 0, 'the block lookup is present')
  const heldLookup = route.slice(heldAt, route.indexOf('select: { id: true }', heldAt))
  assert.ok(heldLookup.includes("status: 'ACTIVE', paymentMode: 'test', endsAt: { gt: new Date() }"), 'the block matches an ACTIVE held test campaign with time left')
  assert.ok(!heldLookup.includes('createdAt'), 'the block lookup is not time-boxed — it refuses a held duplicate at any age')
  assert.ok(!heldLookup.includes("'PENDING'"), 'the block does not swallow PENDING rows from a checkout still in flight')
  // The genuine double-submit still belongs to the recency guard: its
  // query, 90-second window and message are unchanged, and it still
  // runs before any row is created.
  const recencyQuery = "promoterId: me.id, eventId: event.id, tier, createdAt: { gt: new Date(Date.now() - 90_000) }, status: { in: ['PENDING', 'ACTIVE'] }"
  assert.ok(route.includes(recencyQuery), 'the recency guard still covers PENDING and ACTIVE rows created inside 90 seconds')
  assert.ok(route.indexOf(recencyQuery) > blockAt, 'the recency guard runs after the duplicate block')
  assert.ok(route.indexOf(recencyQuery) < route.indexOf('await prisma.promotion.createMany'), 'the recency guard still runs before any row is created')
  // The public window truth agrees with the code: /refunds states the
  // same 90 seconds both guards implement.
  const refunds = read('../app/refunds/page.tsx')
  assert.ok(refunds.includes('A second purchase inside 90 seconds of the first is refused'), 'the refunds page states the implemented 90-second window')
  assert.ok(!refunds.includes('inside a minute'), 'the refunds page no longer understates the window as a minute')
})
