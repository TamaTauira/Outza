import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FOOTER_SOCIAL, SITE_SAME_AS, SITE_SOCIAL } from './site-social'
import { footerPaths, sitemapPaths } from './site-links'

// Footer slim-down pins (owner approval 2026-12-04, superseding the B13/N3
// footer structure; the socials set was settled by the owner's approval
// amendment the same day — all seven channels are shown, superseding both
// the 2026-12-03 full-set direction's replacement and the three-channel
// subset briefly approved earlier on 2026-12-04):
// - the footer is one acknowledgement line plus one row: © line, Privacy,
//   Terms, Contact, About, For promoters, Weekly digest, and all seven
//   social channels (Instagram, TikTok, Threads, YouTube, X, Facebook,
//   LinkedIn);
// - SITE_SOCIAL and SITE_SAME_AS stay the full seven — the schema graph is
//   untouched, and the About hub's "Follow us" shows the full set;
// - the sitemap path set is independent of the rendered footer and loses
//   no URL (sitemapPaths() === the old footerPaths() set);
// - bottom-nav labels can never paint outside their cells (the overflow
//   exception that let a letter slide under the Ask orb is gone) and the
//   labels fit by geometry: the R-12 stepped tracking was replaced by
//   C1 (Ruthless Audit v3, owner-approved 2026-12-04) — 11px labels at
//   letter-spacing 0, a fixed 64px Itinerary column and a fixed 54px
//   Ask column holding the 52px orb (see lib/bottom-nav-geometry.test.ts);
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

test('the slim footer carries the one-line acknowledgement and the single row', () => {
  const footer = read('../components/site-footer.tsx')
  assert.ok(
    footer.includes('VibePeep acknowledges the Traditional Owners of Country throughout Australia and pays respect to Elders past and present.'),
    'the one-line acknowledgement is in the footer',
  )
  assert.ok(footer.includes('/about#acknowledgement-of-country'), 'the acknowledgement links to the About hub section')
  assert.ok(footer.includes('© {year} VibePeep'), 'the © line names VibePeep')
  for (const href of ['/privacy', '/terms', '/contact', '/about', '/promoters', '/about#weekly-digest']) {
    assert.ok(footer.includes(`href: '${href}'`), `the footer row links ${href}`)
  }
  for (const gone of ['DigestCapture', 'FOOTER_CITY_LINKS', 'EXPLORE_LINKS', 'COMPANY_LINKS', 'LEGAL_LINKS', 'SITE_DISCLAIMER', 'BRAND_TAGLINE', 'SuggestionLink', 'vp-foot-grid', 'vp-foot-signoff']) {
    assert.ok(!footer.includes(gone), `the slim footer must not carry ${gone}`)
  }
  const globals = read('../app/globals.css')
  assert.ok(globals.includes('.vp-foot-link {'), 'the slim footer link treatment stays in globals')
  assert.ok(!globals.includes('.vp-foot-grid'), 'the dead footer grid CSS is removed')
  assert.ok(!globals.includes('.vp-foot-legal-list'), 'the dead legal-list CSS is removed')
})

test('the sitemap path set survives the slim footer unchanged', () => {
  assert.deepEqual(sitemapPaths(), footerPaths())
  assert.deepEqual(
    [...sitemapPaths()].sort(),
    [
      '/about', '/accessibility', '/adelaide/events', '/attributions', '/brisbane/events', '/canberra/events',
      '/contact', '/darwin/events', '/disclaimer', '/faq', '/gold-coast/events', '/hobart/events',
      '/how-listings-work', '/legal/archive', '/local', '/melbourne/events', '/perth/events', '/pricing',
      '/privacy', '/promoters', '/refunds', '/sydney/events', '/terms', '/terms/promoters', '/together',
    ].sort(),
  )
})

test('nav labels cannot paint outside their cells, and the C1 geometry holds the fit', () => {
  const css = read('../components/bottom-nav.css')
  const lines = css.split('\n')
  lines.forEach((line, i) => {
    if (!line.includes('.vp-tab-label')) return
    const window = lines.slice(i, i + 6).join('\n')
    assert.ok(!window.includes('overflow: visible'), `bottom-nav.css:${i + 1} tab-label rule must not allow visible overflow`)
  })
  const base = css.match(/\.vp-tab-label \{([^}]*)\}/)
  assert.ok(base, 'base .vp-tab-label rule exists')
  assert.ok(base[1].includes('overflow: hidden'), 'base label rule hides overflow')
  assert.ok(base[1].includes('text-overflow: ellipsis'), 'base label rule ellipsises')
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
