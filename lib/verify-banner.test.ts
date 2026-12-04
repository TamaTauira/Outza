import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// FB2 (H6) pins: the confirm-email banner dismissal lives on the account
// (User.emailBannerDismissedAt), is written only for the signed-in person,
// fails safe until the additive SQL lands, and the banner is suppressed on
// promoter surfaces without touching the consumer mount. Source pins, the
// same style as lib/join-funnel.test.ts.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the dismissal is an additive column on User with matching SQL', () => {
  const schema = read('../prisma/schema.prisma')
  assert.ok(schema.includes('emailBannerDismissedAt DateTime?'), 'User must carry the dismissal timestamp')
  const sql = read('../prisma/sql/20261203_user_email_banner_dismissed.sql')
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS "emailBannerDismissedAt"'), 'the SQL must add the column additively')
  assert.ok(!sql.includes('DROP'), 'the SQL must never drop anything')
})

test('the dismissal route only ever touches the session account', () => {
  const route = read('../app/api/me/verify-banner/route.ts')
  assert.ok(route.includes('getSessionUser()'), 'the route must resolve the person from the session')
  assert.ok(route.includes('where: { id: me.id }'), 'reads and writes must be scoped to the session user id')
  assert.ok(!route.includes('req.json'), 'the route must never accept a user id (or anything) from the request body')
  assert.ok(route.includes('persisted: false'), 'a not-yet-applied column must answer persisted:false, never a 500')
})

test('the session carries the account dismissal to the banner', () => {
  const auth = read('../auth.ts')
  assert.ok(auth.includes('emailBannerDismissedAt: true'), 'the jwt user-row selects must read the dismissal column')
  assert.ok(auth.includes('session.user.emailBannerDismissed'), 'the session must expose the dismissal flag')
  const banner = read('../components/verify-email-banner.tsx')
  assert.ok(banner.includes('emailBannerDismissed'), 'the banner must read the server flag')
  assert.ok(banner.includes("fetch('/api/me/verify-banner', { method: 'POST' })"), 'dismiss must persist on the account')
  assert.ok(banner.includes('localStorage.removeItem(dismissKey(userId))'), 'a failed persist must roll the device flag back')
})

test('the banner is suppressed on promoter surfaces only', () => {
  const shell = read('../components/promoter-shell.tsx')
  assert.ok(!shell.includes('<VerifyEmailBanner embed />'), 'the promoter shell must not mount the banner')
  const providers = read('../components/providers.tsx')
  assert.ok(providers.includes('<VerifyEmailBanner />'), 'the consumer mount must stay')
  const banner = read('../components/verify-email-banner.tsx')
  assert.ok(banner.includes("pathname.startsWith('/promoter')"), 'the consumer variant must still stand down on promoter surfaces')
})

test('the consumer banner never renders over the Ask overlay', () => {
  const banner = read('../components/verify-email-banner.tsx')
  assert.ok(banner.includes("classList.contains('vp-ask-open')"), 'the banner must track the Ask open signal on <html>')
  assert.ok(banner.includes('MutationObserver'), 'the banner must observe the Ask signal, not just read it once')
  assert.ok(banner.includes('allSaved.length === 0 || askOpen'), 'Ask-open must suppress only the consumer banner')
})

test('H4 placement: the account is the banner’s only surface (supersedes P6)', () => {
  const banner = read('../components/verify-email-banner.tsx')
  assert.ok(banner.includes("pathname === '/account'"), 'the account is a banner surface')
  assert.ok(!banner.includes("pathname === '/saved'"), 'Saved is no longer a banner surface (v5 H4)')
  assert.ok(!banner.includes("pathname === '/'"), 'home is no longer a banner surface — the P6 escalation return is gone (v5 H4)')
  assert.ok(!banner.includes('ESCALATION_COPY'), 'the home escalation copy is removed (v5 H4)')
  assert.ok(!banner.includes('reminderDue'), 'the banner no longer reads the reminder-due fact (v5 H4)')
  assert.ok(banner.includes('Confirm your email so we can send reminders. You can keep browsing and saving.'), 'the standard copy stays verbatim on the account surface')
  const route = read('../app/api/me/verify-banner/route.ts')
  assert.ok(route.includes('reminderDue'), 'the route still reports the escalation fact alongside the dismissal (server fact retained)')
  assert.ok(route.includes('savedEventTomorrow(me.id)'), 'the fact is computed for the session account only')
})

test('N1: the save gate reads the account’s full save list, never the upcoming-only list', () => {
  const banner = read('../components/verify-email-banner.tsx')
  // The gate must rest on stable account facts: unverified, undismissed,
  // and the account holds at least one save. The upcoming-only `saved`
  // list is transient — lib/saved filters it with isPastEvent, so a save
  // drops out the moment its event ends and a banner gated on it silently
  // expires while the account is still unverified and undismissed (v9 N1:
  // a fresh account's only save ended 23:59 on its day; the banner was
  // gone from 23:59 that evening, session still verified:false,
  // emailBannerDismissed:false).
  assert.ok(banner.includes('const { allSaved } = useSaved()'), 'the banner must read the full save list from useSaved')
  assert.ok(banner.includes('allSaved.length === 0'), 'the save gate must test the full save list')
  assert.ok(!banner.includes('saved.length === 0'), 'the banner must never gate on the upcoming-only list length')
  assert.ok(!banner.includes('const { saved } = useSaved()'), 'the banner must not consume the upcoming-only list at all')
  const saved = read('../lib/saved.ts')
  assert.ok(saved.includes('setAllSaved(all)'), 'useSaved must keep exposing the unfiltered save list as allSaved')
  assert.ok(saved.includes('setSaved(all.filter((s) => !isPastEvent(s) && !s.unlisted))'), 'the upcoming-only filter stays on `saved` alone — other surfaces keep their semantics; only the banner stops reading it')
})
