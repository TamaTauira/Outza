import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const railCard = readFileSync(new URL('../components/rail-card.tsx', import.meta.url), 'utf8')
const homeRails = readFileSync(new URL('../components/home-rails.tsx', import.meta.url), 'utf8')
const featured = readFileSync(new URL('../components/featured-turnstile.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8')

test('the featured rail renders through the same card as the home rails', () => {
  assert.match(railCard, /export function RailCard/)
  assert.match(homeRails, /import \{ RailCard \} from '@\/components\/rail-card'/)
  assert.match(featured, /import \{ RailCard \} from '@\/components\/rail-card'/)
  assert.ok(!homeRails.includes('function RailCard'), 'home-rails must not keep a private rail card')
  assert.ok(!featured.includes('function FeaturedCard'), 'the bespoke featured card is deleted')
  assert.ok(!featured.includes('FeaturedCard'), 'no reference to the bespoke featured card remains')
})

test('featured cards carry the rail geometry and the card holding-art slot', () => {
  // One geometry for every rail card: 200px on the phone, 4:3 media.
  assert.match(railCard, /w-\[200px\]/)
  assert.match(railCard, /aspect-\[4\/3\]/)
  // The holding art comes from the `card` slot, drawn at 4:3, so it fits
  // the frame exactly instead of the 16:9 `featured` banner being cropped
  // into a portrait frame.
  assert.match(railCard, /kind="card"/)
  assert.match(railCard, /slot="card"/)
  assert.match(railCard, /eventImageSizes\('rail'\)/)
  assert.ok(!featured.includes('slot="featured"'), 'the featured rail no longer asks for the featured holding art')
  assert.ok(!featured.includes('kind="featured"'), 'the featured rail no longer asks for featured image variants')
  assert.ok(!featured.includes('aspect-[4/5]'), 'the portrait featured frame is gone')
  assert.ok(!featured.includes('w-[78vw]'), 'the oversized featured width is gone')
  // The home rails still grid at desktop widths; the featured rail is a
  // one-row scroller at every width (owner directive 2026-11-30), its
  // desktop cards sized to the exact column the grid used to give them.
  assert.match(homeRails, /lg:grid-cols-5/)
  assert.ok(!featured.includes('lg:grid-cols-5'), 'the featured rail no longer grids at desktop widths')
  assert.match(featured, /vp-rail-track flex snap-x gap-\[var\(--vp-card-gap\)\] overflow-x-auto/)
  assert.match(featured, /lg:w-\[calc\(\(100%-4\*var\(--vp-card-gap\)\)\/5\)\]/)
  // The loading hold space matches the card it stands in for.
  assert.match(css, /\.vp-rail-hold\s*\{[^}]*width:\s*200px/)
  assert.match(css, /\.vp-rail-hold\s*\{[^}]*height:\s*14\.5rem/)
  assert.match(css, /\.vp-rail-track\s*\{[^}]*min-height:\s*14\.5rem/)
  // The house card is sized to the same card.
  assert.match(featured, /<HouseCard key="cta" city=\{city\} \/>/)
  assert.match(featured, /flex w-\[200px\] shrink-0 snap-start flex-col justify-center/)
})

test('the featured variant keeps the save button, the creative line and the tier badge', () => {
  assert.match(featured, /<SaveButton tone="media"/)
  assert.match(featured, /creative=\{it\.tier !== 'HOT' \? it\.creative : null\}/)
  // The sponsored labelling is the tier badge it has always been, passed
  // in place of the standard chip — the shared card only falls back to
  // its own Sponsored chip when no badge is provided.
  assert.match(featured, /it\.sponsored \? <span title=/)
  assert.match(featured, />SPONSORED<\/span>/)
  assert.match(railCard, /badge !== undefined \? badge : ev\.sponsored &&/)
  assert.match(railCard, /creative && <p className="truncate text-xs text-primary">\{creative\}<\/p>/)
})

test('the event type sits in the card body on every rail, never on the media', () => {
  // Owner directive (2026-12-01): the type moved off the image overlay
  // into the body, and the Tonight / This weekend rails — which never
  // showed a type at all — carry it too, from the one shared card.
  assert.ok(!featured.includes('categoryLabel'), 'the featured rail no longer passes a media category label')
  assert.ok(!railCard.includes('categoryLabel'), 'the shared card has no media category label prop')
  assert.ok(!railCard.includes('bottom-2 left-2'), 'nothing sits at the media bottom-left any more')
  // The body chip is derived inside the shared card from the event's own
  // category, so the home rails show it with no call-site change.
  assert.match(railCard, /parentCategory\(ev\.category\)/)
  assert.match(railCard, /className="vp-chip"/)
  // The price pill stays on the media, bottom-right.
  assert.match(railCard, /vp-media-chip absolute bottom-2 right-2/)
})

test('option B spotlight treatment: glow on the cards, wash behind the section, eyebrow over the header', () => {
  assert.match(featured, /className="vp-spotlight relative mb-8"/)
  assert.match(featured, /className="vp-spotlight-card h-full w-full lg:w-full"/)
  assert.match(featured, /text-brand-gradient mb-1 text-xs font-bold uppercase tracking-\[0\.22em\]/)
  assert.match(featured, /★ Spotlight/)
  assert.match(css, /\.vp-spotlight\s*\{[^}]*radial-gradient/)
  assert.match(css, /\.vp-spotlight-card\s*\{[^}]*box-shadow:/)
  assert.match(css, /\.vp-spotlight-card\s*\{[^}]*border-color:\s*color-mix/)
  assert.match(css, /\.dark \.vp-spotlight\s*\{[^}]*radial-gradient/)
  assert.match(css, /\.dark \.vp-spotlight-card\s*\{[^}]*box-shadow:/)
})

test('the rail card root is block by its own classes, not by call-site layout', () => {
  // The standard rails place the card as a flex/grid item, which blockifies
  // an inline <a> for free. The featured rail wraps the card in a plain
  // positioning div (for the save button), where the same <a> stays inline
  // and its line box adds leading above and below the block children —
  // live, featured cards measured 252px against the standard 207px with an
  // identical 56px body. The shared card must establish block layout
  // itself so the two call sites can never drift apart this way.
  assert.match(railCard, /className=\{cn\('block w-\[200px\]/)
  // The featured wrapper stays the plain positioning div it is: the fix
  // belongs to the shared card, not to layout classes at the call site.
  assert.match(featured, /<div className="relative w-\[200px\] shrink-0 snap-start lg:w-\[calc\(\(100%-4\*var\(--vp-card-gap\)\)\/5\)\]">/)
})

test('coming up next: click-to-scroll chevrons only — no autoplay, no promoter furniture (R-23)', () => {
  // Obvious manual controls, labelled for assistive tech, with end
  // states driven by the track's real scroll position.
  assert.match(featured, /aria-label="Scroll left"/)
  assert.match(featured, /aria-label="Scroll right"/)
  // End states use aria-disabled, never the disabled attribute, so a
  // chevron at its end never drops a keyboard user's focus to the body.
  assert.match(featured, /aria-disabled=\{!canLeft\}/)
  assert.match(featured, /aria-disabled=\{!canRight\}/)
  assert.ok(!featured.includes(' disabled={'), 'chevrons must not use the disabled attribute')
  assert.match(featured, /scrollBy\(\{ left: dir \* el\.clientWidth, behavior: reduced \? 'auto' : 'smooth' \}\)/)
  // R-23: the rail never moves on its own. The autoplay, its Pause/Play
  // control and the idle-resume machinery are gone, and so is the
  // promoter link that used to sit in this consumer rail's header.
  assert.ok(!featured.includes('AUTO_ADVANCE_MS'), 'the auto-scroll cadence is retired')
  assert.ok(!featured.includes('setInterval'), 'the rail carries no auto-scroll timer')
  assert.ok(!featured.includes('Pause auto-scroll'), 'the Pause button is retired')
  assert.ok(!featured.includes('Play auto-scroll'), 'the Play button is retired')
  assert.ok(!featured.includes('Put your gig up here'), 'the promoter link is off the consumer rail')
  assert.ok(!featured.includes('/promoters'), 'nothing in the rail links to promoter surfaces')
  // The house card promotes the city's events, never the ad slot
  // itself: no prices, no packages, no tier pitch. The HOUSE AD label
  // is the ratified house-ad label, unchanged.
  assert.match(featured, /function HouseCard/)
  assert.match(featured, />HOUSE AD<\/span>/)
  assert.match(featured, /More on in \{place\}/)
  // Audit v3 N15c supersedes the line-up link pin: the house card's
  // only effect was scrolling to the board, so it no longer looks like
  // a control — it is a plain signpost and nothing links to #line-up.
  assert.ok(!featured.includes('href="#line-up"'), 'the house card must not be a scroll-only link that looks like a card')
  assert.match(featured, /Keep scrolling/)
  assert.ok(!featured.includes('This spot could be yours'), 'the house card must not sell the slot')
  assert.ok(!featured.includes('formatAud'), 'the house card carries no package prices')
  // Both card wrappers carry the desktop calc width (parity is pinned
  // per wrapper, not just on the first match in the file).
  assert.match(featured, /function HouseCard[\s\S]*?lg:w-\[calc\(\(100%-4\*var\(--vp-card-gap\)\)\/5\)\]/)
  assert.ok(!featured.includes('lg:overflow-visible'), 'the featured track never un-clips at desktop widths')
})
