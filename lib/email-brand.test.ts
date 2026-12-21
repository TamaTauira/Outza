import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { EMAIL_BUTTON, EMAIL_SPACE, emailButton, emailDocument, emailMetaLine } from './email-brand'

function channel(hex: string, index: number) {
  const n = parseInt(hex.slice(1), 16)
  const value = (n >> (16 - index * 8)) & 255
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function contrast(a: string, b: string) {
  const lum = (hex: string) => 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2)
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

test('the shared email pill is orange ink on orange, 46px tall', () => {
  assert.equal(EMAIL_BUTTON, '#FF7A35')
  const html = emailButton('https://vibepeep.example/verify', 'Confirm email')
  assert.match(html, /strokecolor="#FF7A35"/)
  assert.match(html, /fillcolor="#FF7A35"/)
  assert.match(html, /height:46px;v-text-anchor:middle/)
  assert.match(html, /height="46"/)
  assert.match(html, /color:#1A1408/)
  assert.doesNotMatch(html, /#141414/)
  assert.doesNotMatch(html, /height:40px/)
  const pad = /padding:(\d+)px 22px/.exec(html)
  const line = /line-height:(\d+)px/.exec(html)
  assert.ok(pad && line)
  assert.equal(Number(pad[1]) + Number(line[1]) + Number(pad[1]), 46)
  assert.ok(contrast('#1A1408', EMAIL_BUTTON) >= 7)
})

test('the email meta line carries the date range only for a city the banner already names', () => {
  // City-baked banners carry the city in their area locator, so the band
  // must not print it a second time.
  assert.equal(emailMetaLine('Sydney', 'THIS WEEK'), 'THIS WEEK')
  assert.equal(emailMetaLine('Melbourne', 'THIS WEEK'), 'THIS WEEK')
  assert.equal(emailMetaLine('Gold Coast', 'THIS WEEK'), 'THIS WEEK')
  // A city with no baked banner variant keeps its label in the band: it is
  // the only place the header names it.
  assert.equal(emailMetaLine('Newcastle', 'THIS WEEK'), 'NEWCASTLE · THIS WEEK')
})

test('dark-mode shell rules keep the pill orange', () => {
  const html = emailDocument({
    title: 'Confirm your email',
    rows: `<tr><td>${emailButton('https://vibepeep.example/reset', 'Choose a new password')}</td></tr>`,
  })
  const darkStart = html.indexOf('@media (prefers-color-scheme: dark)')
  const darkEnd = html.indexOf('[data-ogsc]')
  const dark = html.slice(darkStart, darkEnd)
  assert.match(dark, /\.email-btn,\.email-btn a\{background-color:#FF7A35!important;color:#1A1408!important\}/)
  assert.doesNotMatch(dark, /\.email-btn[^}]*#(?:141414|101010|0c0f0e|171c19)/i)
  assert.match(html, /\[data-ogsc\] \.email-btn,\[data-ogsc\] \.email-btn a\{background-color:#FF7A35!important;color:#1A1408!important\}/)
  assert.match(html, /\[data-ogsb\] \.email-btn,\[data-ogsb\] \.email-btn a\{background-color:#FF7A35!important;color:#1A1408!important\}/)
})

test('city-baked kinds pick the city header; other kinds and unknown cities keep the plain one', () => {
  const cityHtml = emailDocument({ title: 'The Weekender', rows: '', banner: 'newsletter', bannerCity: 'Sydney' })
  assert.match(cityHtml, /email-headers\/newsletter-sydney\.png/)
  assert.match(cityHtml, /width="600" height="200"/)
  const goldCoast = emailDocument({ title: 'Fresh matches', rows: '', banner: 'matches', bannerCity: 'Gold Coast' })
  assert.match(goldCoast, /email-headers\/matches-gold-coast\.png/)
  const plainHtml = emailDocument({ title: 'Your account', rows: '', banner: 'account', bannerCity: 'Sydney' })
  assert.match(plainHtml, /email-headers\/account\.png/)
  const unknownHtml = emailDocument({ title: 'The Weekender', rows: '', banner: 'newsletter', bannerCity: 'Alice Springs' })
  assert.match(unknownHtml, /email-headers\/newsletter\.png/)
})

test('the footer carries the real lockup image, not a text wordmark', () => {
  const html = emailDocument({ title: 'Your account', rows: '', banner: 'account' })
  assert.match(html, /<img src="[^"]*\/brand\/vibepeep-lockup-dark@3x\.png" alt="VibePeep" width="108" height="28"/)
  assert.match(html, /width:108px;height:28px;border:0;margin:0 auto;/)
  assert.doesNotMatch(html, /background-clip:text/)
  assert.doesNotMatch(html, /-webkit-text-fill-color/)
  assert.doesNotMatch(html, />Vibe<span/)
})

test('the shell leaves a full section gap before the footer', () => {
  const html = emailDocument({ title: 'Your account', rows: '<tr><td>Body</td></tr>', banner: 'account' })
  // The value is pinned literally, not derived from EMAIL_SPACE.lg, so a
  // change to the spacing scale cannot silently change the footer gap.
  const spacer = '<tr><td height="20" style="height:20px;font-size:0;line-height:0;">&nbsp;</td></tr>'
  assert.equal(EMAIL_SPACE.lg, 20)
  assert.ok(html.includes(spacer), 'document carries the pre-footer spacer row')
  assert.equal(html.split(spacer).length - 1, 1, 'exactly one spacer row')
  assert.ok(html.indexOf(spacer) > html.indexOf('Body'), 'spacer follows the body rows')
  assert.ok(html.indexOf(spacer) < html.indexOf('class="footbg"'), 'spacer precedes the footer cell')
})

test('with a meta band, the header image rounds its top corners and the band rounds the bottom', () => {
  const html = emailDocument({
    title: 'The Daily Drop',
    rows: '',
    banner: 'daily-drop',
    bannerCity: 'Sydney',
    meta: 'SUN, 29 NOV',
  })
  assert.match(html, /email-headers\/daily-drop-sydney\.png"[^>]*border-radius:12px 12px 0 0;/)
  assert.match(html, /class="hdr"[^>]*border-radius:12px 12px 0 0;/)
  assert.match(html, /class="band px"[^>]*border-radius:0 0 12px 12px;/)
})

test('without a meta band, the header image and its cell round all four corners', () => {
  const html = emailDocument({ title: 'Your account', rows: '', banner: 'account' })
  assert.match(html, /email-headers\/account\.png"[^>]*border-radius:12px;/)
  assert.match(html, /class="hdr"[^>]*border-radius:12px;/)
  assert.doesNotMatch(html, /class="band px"/)
})

test('the footer social row uses the @3x icons at the pinned 36px size', () => {
  const html = emailDocument({ title: 'Your account', rows: '', banner: 'account' })
  for (const id of ['instagram', 'tiktok', 'threads', 'youtube', 'x', 'facebook', 'linkedin']) {
    assert.match(html, new RegExp(`/email-icons/${id}@3x\\.png" alt="[^"]*" width="36" height="36"`))
    assert.doesNotMatch(html, new RegExp(`/email-icons/${id}\\.png`))
    assert.ok(
      existsSync(new URL(`../public/email-icons/${id}@3x.png`, import.meta.url)),
      `public/email-icons/${id}@3x.png must exist`,
    )
  }
})

test('the dark grounds carry the gradient shield Gmail dark mode cannot invert', () => {
  // Gmail dark mode lightness-inverts plain background colours but leaves
  // background images alone; without the shield on each cell the #141414
  // ground renders near-white and the white lockup text disappears into it.
  // Each assertion pins one cell's inline style (not just the shell CSS),
  // because the inline application is the part that survives Gmail.
  const shield = 'background-image:linear-gradient\\(#141414,#141414\\)'
  const html = emailDocument({ title: 'Your account', rows: '', banner: 'account' })
  assert.match(html, new RegExp(`class="footbg"[^>]*${shield}`))
  assert.match(html, new RegExp(`class="hdr"[^>]*${shield}`))
  assert.match(html, /\.footbg,\.band,\.hdr\{[^}]*background-image:linear-gradient\(#141414,#141414\)!important\}/)
  const banded = emailDocument({
    title: 'The Daily Drop',
    rows: '',
    banner: 'daily-drop',
    bannerCity: 'Sydney',
    meta: 'SUN, 29 NOV',
  })
  assert.match(banded, new RegExp(`class="band px"[^>]*${shield}`))
})

test('footer links and socials keep their shipped sizing and the wordmark stays image-only', () => {
  const html = emailDocument({ title: 'Your account', rows: '', banner: 'account' })
  // Footer text links stay inline anchors with side margins, no padded hit box.
  assert.match(html, /class="flink"[^>]*style="color:#FFB088;[^"]*white-space:nowrap;margin:0 8px;"/)
  assert.doesNotMatch(html, /class="flink"[^>]*padding:/)
  // Social cells keep their 5px cell padding around a plain anchor; the 36px disc is the tap target.
  assert.match(html, /<td style="padding:0 5px;"><a href="[^"]*" style="text-decoration:none;"><img src="[^"]*\/email-icons\/instagram@3x\.png"/)
  assert.doesNotMatch(html, /style="display:block;padding:4px;text-decoration:none;"/)
  // The footer link row keeps its shipped 26px line height.
  assert.match(html, /font-size:13px;line-height:26px;padding-top:14px;text-align:center;/)
  // No visually-hidden live-text wordmark: the footer lockup is the image alone.
  assert.doesNotMatch(html, /aria-hidden="true" style="display:block;width:1px;height:1px/)
})
