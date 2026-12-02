import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FOOTER_SOCIAL, SITE_SAME_AS, SITE_SOCIAL } from './site-social'

// B13 (R-44, R-12, R-66) pins:
// - the footer promotes only the three active social channels, while the
//   full profile list keeps backing the Organization sameAs graph;
// - the Explore/Company/Legal footer groups stand open at every width and
//   only Cities keeps its default-closed phone accordion (PR #523);
// - the footer ends on the tagline sign-off, under the disclaimer;
// - bottom-nav labels can never paint outside their cells (the overflow
//   exception that let a letter slide under the Ask orb is gone) and the
//   stepped tracking that makes the long labels fit is in place;
// - the mascot's reaction glyphs are CSS content, not DOM text, so they
//   stay out of the page's text layer.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the footer social subset is exactly the three active channels, in site order', () => {
  assert.deepEqual(
    FOOTER_SOCIAL.map((item) => item.id),
    ['instagram', 'tiktok', 'threads'],
  )
  assert.deepEqual(
    FOOTER_SOCIAL.map((item) => item.href),
    ['https://www.instagram.com/vibe.peep', 'https://www.tiktok.com/@vibe.peep', 'https://www.threads.com/@vibe.peep'],
  )
})

test('the full profile list still backs sameAs', () => {
  assert.equal(SITE_SOCIAL.length, 7)
  assert.deepEqual(SITE_SAME_AS, SITE_SOCIAL.map((item) => item.href))
})

test('the footer renders the subset, not the full list', () => {
  const footer = read('../components/site-footer.tsx')
  assert.ok(footer.includes('FOOTER_SOCIAL.map'), 'site-footer.tsx must render FOOTER_SOCIAL')
  assert.ok(!footer.includes('SITE_SOCIAL.map'), 'site-footer.tsx must not render the full SITE_SOCIAL list')
})

test('link groups stand open; only Cities keeps the accordion', () => {
  const footer = read('../components/site-footer.tsx')
  assert.ok(footer.includes('title="Cities" links={FOOTER_CITY_LINKS} cities accordion'), 'Cities keeps its accordion')
  assert.ok(footer.includes('title="Explore" links={EXPLORE_LINKS} />'), 'Explore stands open')
  assert.ok(footer.includes('title="Company" links={COMPANY_LINKS}'), 'Company stands open')
  assert.ok(footer.includes('title="Legal" links={LEGAL_LINKS} />'), 'Legal stands open')
  const globals = read('../app/globals.css')
  assert.ok(globals.includes('.vp-foot-static.vp-foot-static--always { display: block; }'), 'open groups display at every width')
})

test('the footer ends on the tagline sign-off, after the disclaimer', () => {
  const footer = read('../components/site-footer.tsx')
  const disclaimerAt = footer.indexOf('{SITE_DISCLAIMER}')
  const signoffAt = footer.indexOf('vp-foot-signoff')
  assert.ok(disclaimerAt >= 0 && signoffAt > disclaimerAt, 'the sign-off follows the disclaimer')
  assert.ok(footer.includes('VibePeep — {BRAND_TAGLINE}'), 'the sign-off carries the brand tagline')
})

test('nav labels cannot paint outside their cells, and the fit tracking is stepped', () => {
  const css = read('../components/bottom-nav.css')
  const lines = css.split('\n')
  lines.forEach((line, i) => {
    if (!line.includes('.vp-tab-label')) return
    const window = lines.slice(i, i + 6).join('\n')
    assert.ok(!window.includes('overflow: visible'), `bottom-nav.css:${i + 1} tab-label rule must not allow visible overflow`)
  })
  assert.ok(css.includes('@container (max-width: 26rem)'), 'first tracking step present')
  assert.ok(css.includes('letter-spacing: -0.07em'), '26rem tracking step present')
  assert.ok(css.includes('letter-spacing: -0.1em'), '22.5rem tracking step present')
  assert.ok(css.includes('letter-spacing: -0.13em'), '20.5rem tracking step present')
})

test('mascot reaction glyphs are CSS content, not DOM text', () => {
  const tsx = read('../components/vibepeep-mascot.tsx')
  for (const glyph of ['♥', '🐾', '♪', '♫', '✦', '✧']) {
    assert.ok(!tsx.includes(glyph), `vibepeep-mascot.tsx must not carry the ${glyph} glyph as text`)
  }
  assert.ok(!tsx.includes('<span>z</span>'), 'the zzz glyphs must not be DOM text either')
  const css = read('../components/vibepeep-mascot.css')
  for (const rule of [
    ".vp-heart::before { content: '♥'; }",
    ".vp-zzz span::before { content: 'z'; }",
    ".vp-paw::before { content: '🐾'; }",
    ".vp-note-a::before { content: '♪'; }",
    ".vp-note-b::before { content: '♫'; }",
    ".vp-star-r::before { content: '✧'; }",
  ]) {
    assert.ok(css.includes(rule), `vibepeep-mascot.css must carry ${rule}`)
  }
})
