import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FOOTER_SOCIAL, SITE_SAME_AS, SITE_SOCIAL } from './site-social'

// B13 (R-44, R-12, R-66) pins, with the socials pin updated by the
// 2026-12-03 owner direction that reversed the B13 subset:
// - the footer shows every public profile — the full SITE_SOCIAL list,
//   in site order — and the same list backs the Organization sameAs graph;
// - the Explore/Company footer groups stand open at every width and
//   only Cities keeps its default-closed phone accordion (PR #523);
//   Legal stood open in the grid until N3 (Ruthless Audit v3) moved it
//   below the end-of-page join block as a two-column list — still fully
//   visible, never behind an accordion;
// - the footer ends on the tagline sign-off, under the disclaimer;
// - bottom-nav labels can never paint outside their cells (the overflow
//   exception that let a letter slide under the Ask orb is gone) and the
//   labels fit by geometry: the R-12 stepped tracking was replaced by
//   C1 (Ruthless Audit v3, owner-approved 2026-12-04) — 11px labels at
//   letter-spacing 0, a fixed 64px Itinerary column and a fixed 54px
//   Ask column holding the 44px orb (see lib/bottom-nav-geometry.test.ts);
// - the mascot's reaction glyphs are CSS content, not DOM text, so they
//   stay out of the page's text layer.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the footer shows all seven profiles, in site order', () => {
  assert.deepEqual(
    FOOTER_SOCIAL.map((item) => item.id),
    ['instagram', 'tiktok', 'threads', 'youtube', 'x', 'facebook', 'linkedin'],
  )
  assert.deepEqual(
    FOOTER_SOCIAL.map((item) => item.href),
    [
      'https://www.instagram.com/vibe.peep',
      'https://www.tiktok.com/@vibe.peep',
      'https://www.threads.com/@vibe.peep',
      'https://www.youtube.com/@vibepeep',
      'https://x.com/vibepeepau',
      'https://www.facebook.com/profile.php?id=61596638167228',
      'https://www.linkedin.com/company/vibepeep',
    ],
  )
  assert.deepEqual(FOOTER_SOCIAL, SITE_SOCIAL)
})

test('the full profile list still backs sameAs', () => {
  assert.equal(SITE_SOCIAL.length, 7)
  assert.deepEqual(SITE_SAME_AS, SITE_SOCIAL.map((item) => item.href))
})

test('the footer renders FOOTER_SOCIAL, not the raw list', () => {
  const footer = read('../components/site-footer.tsx')
  assert.ok(footer.includes('FOOTER_SOCIAL.map'), 'site-footer.tsx must render FOOTER_SOCIAL')
  assert.ok(!footer.includes('SITE_SOCIAL.map'), 'site-footer.tsx must not render the full SITE_SOCIAL list')
})

test('link groups stand open; only Cities keeps the accordion', () => {
  const footer = read('../components/site-footer.tsx')
  assert.ok(footer.includes('title="Cities" links={FOOTER_CITY_LINKS} cities accordion'), 'Cities keeps its accordion')
  assert.ok(!/<details[^>]*\bopen\b/.test(footer), 'no footer accordion may start open (Cities stays default-closed)')
  assert.ok(footer.includes('title="Explore" links={EXPLORE_LINKS} />'), 'Explore stands open')
  assert.ok(footer.includes('title="Company" links={COMPANY_LINKS}'), 'Company stands open')
  // N3: Legal left the grid for the two-column block under the join block.
  assert.ok(footer.includes('className="vp-foot-legal"'), 'Legal closes the footer as its own open block (N3)')
  assert.ok(footer.includes('LEGAL_LINKS.map'), 'the legal block renders every legal link (N3)')
  assert.ok(
    footer.indexOf('vp-foot-legal') > footer.indexOf('variant="join"'),
    'the legal block sits below the join block (N3)',
  )
  const globals = read('../app/globals.css')
  assert.ok(globals.includes('.vp-foot-static.vp-foot-static--always { display: block; }'), 'open groups display at every width')
  assert.ok(globals.includes('.vp-foot-legal-list'), 'the legal list is a two-column grid (N3)')
})

test('the footer ends on the tagline sign-off, after the disclaimer', () => {
  const footer = read('../components/site-footer.tsx')
  const disclaimerAt = footer.indexOf('{SITE_DISCLAIMER}')
  const signoffAt = footer.indexOf('vp-foot-signoff')
  assert.ok(disclaimerAt >= 0 && signoffAt > disclaimerAt, 'the sign-off follows the disclaimer')
  assert.ok(footer.includes('VibePeep — {BRAND_TAGLINE}'), 'the sign-off carries the brand tagline')
})

test('nav labels cannot paint outside their cells, and the C1 geometry holds the fit', () => {
  const css = read('../components/bottom-nav.css')
  const lines = css.split('\n')
  lines.forEach((line, i) => {
    if (!line.includes('.vp-tab-label')) return
    const window = lines.slice(i, i + 6).join('\n')
    assert.ok(!window.includes('overflow: visible'), `bottom-nav.css:${i + 1} tab-label rule must not allow visible overflow`)
  })
  // The base rule is the containment the whole fix leans on: hidden
  // overflow + ellipsis, so a too-wide label can never reach the Ask face.
  const base = css.match(/\.vp-tab-label \{([^}]*)\}/)
  assert.ok(base, 'base .vp-tab-label rule exists')
  assert.ok(base[1].includes('overflow: hidden'), 'base label rule hides overflow')
  assert.ok(base[1].includes('text-overflow: ellipsis'), 'base label rule ellipsises')
  // C1 supersedes the R-12 stepped tracking: labels are 11px at
  // letter-spacing 0 in the base rule, and no container tracking steps
  // may come back — the fit is held by the column geometry instead.
  assert.ok(base[1].includes('font-size: 11px'), 'base label rule sets 11px labels (C1)')
  assert.ok(base[1].includes('letter-spacing: 0'), 'base label rule sets letter-spacing 0 (C1)')
  const steps = [...css.matchAll(/@container \(max-width: ([\d.]+)rem\) \{\s*\.vp-tab-label \{\s*letter-spacing: (-[\d.]+em)/g)].map(
    (m) => [m[1], m[2]],
  )
  assert.deepEqual(steps, [])
})

test('mascot reaction glyphs are CSS content, not DOM text', () => {
  const tsx = read('../components/vibepeep-mascot.tsx')
  for (const glyph of ['♥', '🐾', '♪', '♫', '✦', '✧']) {
    assert.ok(!tsx.includes(glyph), `vibepeep-mascot.tsx must not carry the ${glyph} glyph as text`)
  }
  assert.ok(!tsx.includes('>z<') && !tsx.includes('>Z<'), 'the zzz glyphs must not be DOM text either')
  const css = read('../components/vibepeep-mascot.css')
  for (const rule of [
    ".vp-heart::before { content: '♥'; }",
    ".vp-zzz span::before { content: 'z'; }",
    ".vp-zzz span:nth-child(3)::before { content: 'Z'; }",
    ".vp-paw::before { content: '🐾'; }",
    ".vp-note-a::before { content: '♪'; }",
    ".vp-note-b::before { content: '♫'; }",
    ".vp-star-c::before { content: '✦'; }",
    ".vp-star-r::before { content: '✧'; }",
  ]) {
    assert.ok(css.includes(rule), `vibepeep-mascot.css must carry ${rule}`)
  }
})
